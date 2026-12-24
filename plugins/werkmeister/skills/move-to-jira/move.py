"""Move GitHub issues into a Jira project, then (with --close) close them on GitHub.

Rerunnable: the GitHub->Jira key map is saved after every create, so a rerun
skips what exists and finishes what failed. Credentials: JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN in the
environment, from eval "$(werkmeister project env <project>)"; nothing is read from ~/.werkmeister here.
Run: python3 -I move.py --repo OWNER/NAME --project KEY (--all-open | --issues N ...) [--dry-run] [--close]
"""
import argparse, base64, json, os, re, shutil, subprocess, sys, urllib.error, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
TYPE_LABELS = {'bug': 'Bug', 'enhancement': 'Story', 'feature': 'Story', 'task': 'Task'}

ap = argparse.ArgumentParser()
ap.add_argument('--repo', required=True)
ap.add_argument('--project', required=True)
sel = ap.add_mutually_exclusive_group(required=True)
sel.add_argument('--all-open', action='store_true')
sel.add_argument('--issues', type=int, nargs='+')
ap.add_argument('--existing', nargs='*', action='extend', default=[], metavar='N=KEY',
                help='GitHub issues already tracked in Jira: map refs to KEY, close on GitHub, create nothing')
ap.add_argument('--priority', default='Medium')
ap.add_argument('--dry-run', action='store_true', help='print the plan, write nothing')
ap.add_argument('--close', action='store_true', help='comment the Jira link on each GitHub issue and close it as not planned')
a = ap.parse_args()

def gh(*args):
    return json.loads(subprocess.run(['gh', *args], capture_output=True, text=True, check=True).stdout or 'null')

env = [os.environ.get(k, '').strip() for k in ('JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN')]
if not all(env):
    sys.exit('no Jira credentials: run eval "$(werkmeister project env <project>)" first '
             '(JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN must be set)')
BASE = env[0].rstrip('/')
H = {'Authorization': 'Basic ' + base64.b64encode(f'{env[1]}:{env[2]}'.encode()).decode(),
     'Accept': 'application/json', 'Content-Type': 'application/json'}

def jira(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, headers=H,
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            t = r.read()
            return json.loads(t) if t else None
    except urllib.error.HTTPError as e:
        sys.exit(f'{method} {path} -> {e.code}: {e.read().decode()[:500]}\nFix and rerun; finished items are skipped.')

state = os.path.expanduser(f"~/.cache/issue-moves/{a.repo.replace('/', '_')}-{a.project}.json")
os.makedirs(os.path.dirname(state), exist_ok=True)
m = {int(k): v for k, v in json.load(open(state)).items()} if os.path.exists(state) else {}
save = lambda: json.dump(m, open(state, 'w'), indent=1)

# --- gather
view = lambda n: gh('issue', 'view', str(n), '-R', a.repo, '--json', 'number,title,body,labels,url,author,createdAt,state,stateReason,comments')
MOVED = re.compile(r'(?:Moved to Jira|tracked in Jira as):?\s*\[?([A-Z][A-Z0-9]+-\d+)')
def moved_key(i):  # the comment this script (or a person) left when moving it
    return next((x[1] for c in i['comments'] for x in [MOVED.search(c['body'])] if x), None)

existing = {int(n): k for n, k in (e.split('=') for e in a.existing)}
m.update(existing)
nums = a.issues or [i['number'] for i in gh('issue', 'list', '-R', a.repo, '--state', 'open', '--limit', '500', '--json', 'number')]
issues = {}
for n in nums:
    if n in existing: continue
    i = view(n)
    if (k := moved_key(i)) and n not in m:
        m[n] = k
        if i['state'] == 'OPEN':  # a ticket made elsewhere: link and close like --existing, never rewrite it
            existing[n] = k
            continue
    if i['state'] != 'OPEN' and n not in m:
        print(f"  skip #{n}: already closed ({(i['stateReason'] or 'closed').lower().replace('_', ' ')}) and not in Jira. Track it only if the person asks.")
        continue
    if i['state'] != 'OPEN':
        print(f'  skip #{n}: already moved to {m[n]}')
        continue
    issues[n] = i
nums = list(issues)
save()
api = lambda n, p: [x['number'] for x in gh('api', f'repos/{a.repo}/issues/{n}/{p}') or []]
children = {n: [c for c in api(n, 'sub_issues') if c in issues] for n in nums}
parent = {c: p for p, cs in children.items() for c in cs}
deps = {}
for n in nums:  # GitHub "blocked by" relationships plus a "**Depends on**" list in the body
    sec = re.search(r'\*\*Depends on\*\*\s*\n((?:\s*[-*].*\n?)+)', issues[n]['body'] or '')
    deps[n] = sorted(set(api(n, 'dependencies/blocked_by')) | {int(d) for d in re.findall(r'#(\d+)', sec[1] if sec else '')})

for d in {d for ds in deps.values() for d in ds} - set(issues) - set(m):  # deps outside the set: moved earlier?
    if k := moved_key(view(d)): m[d] = k
save()

valid = {t['name'] for t in jira('GET', f'/rest/api/3/issue/createmeta/{a.project}/issuetypes')['issueTypes']}
def itype(n):
    if children[n]: return 'Epic'
    t = next((TYPE_LABELS[l['name']] for l in issues[n]['labels'] if l['name'] in TYPE_LABELS), 'Task')
    return t if t in valid else 'Task'

# --- plan
order = sorted(nums, key=lambda n: (itype(n) != 'Epic', n))  # epics first so children can point at them
print(f'{len(nums)} issue(s) from {a.repo} -> {a.project}' + (f', {len(existing)} already tracked' if existing else ''))
for n in order:
    print(f"  #{n} {m.get(n, 'NEW'):>7}  {itype(n):5}  parent=#{parent.get(n, '-')}  blocked_by={deps[n] or '-'}  {issues[n]['title'][:60]}")
    for d in deps[n]:
        if d not in issues and d not in m: print(f'      ! #{d} is not being moved and has no Jira key: link skipped (add --existing {d}=KEY?)')
if a.dry_run: sys.exit(0)

# --- create
for n in order:
    if n in m: continue
    i = issues[n]
    f = {'project': {'key': a.project}, 'summary': i['title'], 'issuetype': {'name': itype(n)},
         'labels': [l['name'].replace(' ', '-') for l in i['labels'] if l['name'] not in TYPE_LABELS]}
    if itype(n) != 'Epic': f['priority'] = {'name': a.priority}
    if n in parent: f['parent'] = {'key': m[parent[n]]}
    m[n] = jira('POST', '/rest/api/3/issue', {'fields': f})['key']
    save()
    print(f'#{n} -> {m[n]}')

# --- descriptions (refs to moved issues rewritten to Jira keys)
# Installed outside the plugin folder: it may be the repo checkout or Claude's plugin cache.
conv = os.path.expanduser('~/.cache/werkmeister/md2adf')
os.makedirs(conv, exist_ok=True)
shutil.copy(os.path.join(HERE, 'md2adf', 'conv.mjs'), conv)
if not os.path.isdir(os.path.join(conv, 'node_modules', 'marklassian')):
    subprocess.run(['npm', 'install', '--silent', '--prefix', conv, 'marklassian@1.2.1'], check=True)
ref = re.compile(r'(?<![\w/])#(\d+)\b')
for n in order:
    i = issues[n]
    md = (f"Moved from GitHub [#{n}]({i['url']}), opened by @{i['author']['login']} on {i['createdAt'][:10]}.\n\n---\n\n"
          + ref.sub(lambda x: m.get(int(x[1]), x[0]), i['body'] or ''))
    adf = json.loads(subprocess.run(['node', os.path.join(conv, 'conv.mjs')], input=md,
                                    capture_output=True, text=True, check=True).stdout)
    jira('PUT', f'/rest/api/3/issue/{m[n]}', {'fields': {'description': adf}})

# --- Blocks links (Jira's API is backwards: inwardIssue is the blocker)
for n in order:
    have = {l['inwardIssue']['key'] for l in jira('GET', f'/rest/api/3/issue/{m[n]}?fields=issuelinks')['fields']['issuelinks']
            if l['type']['name'] == 'Blocks' and 'inwardIssue' in l}
    for d in deps[n]:
        if d in m and m[d] not in have:
            jira('POST', '/rest/api/3/issueLink', {'type': {'name': 'Blocks'}, 'inwardIssue': {'key': m[d]}, 'outwardIssue': {'key': m[n]}})
            print(f'{m[d]} blocks {m[n]}')

# --- close on GitHub
if a.close:
    for n in [*order, *existing]:
        if gh('issue', 'view', str(n), '-R', a.repo, '--json', 'state')['state'] != 'OPEN': continue
        k = m[n]
        subprocess.run(['gh', 'issue', 'close', str(n), '-R', a.repo, '-r', 'not planned', '-c',
                        f'Moved to Jira: [{k}]({BASE}/browse/{k}). Tracking continues there.'], check=True, capture_output=True)
        print(f'#{n} closed -> {k}')
print(f'map: {state}')
