"""Backlog health report for a Jira or GitHub project. Prints Markdown; its only write is the last-triage mark
(Jira: the project property werkmeister.triage, read by every machine; GitHub: a local file).

  python3 -I report.py --project KEY --board ID [--epic-steps [EPIC]] [--details] [--verify] [--out FILE] [--notify]
  python3 -I report.py --tracker github --owner ORG --board N --project NAME --components a,b [--out FILE] [--notify]
  python3 -I report.py ... --unplaced         # only the new tickets that still need a place, for next-wave (no mark)
  python3 -I report.py --project KEY --mark   # record that triage was just done (new = created after this)
  python3 -I report.py --self-test            # check the placement rules on fixtures, no Jira or GitHub
"""
import argparse, base64, datetime as dt, json, os, re, shutil, subprocess, sys, urllib.error, urllib.parse, urllib.request
import importlib.util as _iu
_s = _iu.spec_from_file_location("jira_creds", os.path.join(os.path.dirname(os.path.abspath(__file__)), "jira_creds.py"))
_jc = _iu.module_from_spec(_s); _s.loader.exec_module(_jc)  # by path: the scripts run with -I (SW-994)

ap = argparse.ArgumentParser()
ap.add_argument('--tracker', choices=('jira', 'github'), default='jira')
ap.add_argument('--project', help='Jira: the project key. GitHub: the werkmeister project name (names the last-triage mark)')
ap.add_argument('--board', type=int, help='Jira: the board id. GitHub: the Projects (v2) number')
ap.add_argument('--owner', help='GitHub: the org that owns the Projects board (tracker.org)')
ap.add_argument('--components', default='', help='GitHub: repo.components names, comma-separated; a label with one of these names is the component')
ap.add_argument('--epic-steps', nargs='?', const='*', metavar='EPIC',
                help='check the step rule: each child of EPIC (bare: of any epic) sits just above the tickets it "relates to"')
ap.add_argument('--details', action='store_true',
                help='also print the whole board order with links, the open groups, and each new ticket in full (triage step 2 reads these)')
ap.add_argument('--verify', action='store_true', help='exit 1 on order problems or unlinked dependencies, else record the last-triage mark')
ap.add_argument('--unplaced', action='store_true',
                help='print only the To Do tickets created since the last triage that need a component or a position, then the board order; exit 0')
ap.add_argument('--out')
ap.add_argument('--notify', action='store_true', help='macOS notification with the counts')
ap.add_argument('--mark', action='store_true')
ap.add_argument('--stale-days', type=int, default=30)
ap.add_argument('--review-days', type=int, default=7)
ap.add_argument('--self-test', action='store_true')
a = ap.parse_args()
if not a.self_test and not (a.project and (a.mark or a.board)):
    ap.error('--project and --board are required (the skill reads them from projects: in ~/.werkmeister/config.yaml)')
if a.tracker == 'github' and not (a.self_test or a.mark or a.owner):
    ap.error('--tracker github needs --owner (the project\'s tracker.org)')

PRI = {'Highest': 0, 'High': 1, 'Medium': 2, 'Low': 3, 'Lowest': 4}
WIP = {'in review': 0, 'in progress': 1}

def placement(keys, f, epic_steps):
    """SKILL.md rules the "blocks" check can't see: work in progress on top, no priority rising
    down the order, epics last; with epic_steps, each epic step directly above the tickets it relates to
    (a project rule, opt-in so a project without step epics isn't flagged for every epic child)."""
    epic = lambda k: f[k]['issuetype']['name'] == 'Epic'
    cards = [k for k in keys if not epic(k)]
    pos = {k: n for n, k in enumerate(cards)}
    wip = lambda k: WIP.get(f[k]['status']['name'].lower(), 2)
    pri = lambda k: PRI.get(f[k]['priority']['name'], 2)
    out = []
    for k in cards:
        above = [j for j in cards[:pos[k]] if wip(j) > wip(k)]
        if above: out.append(f"- {k} ({f[k]['status']['name']}) is ranked below {above[0]} ({f[above[0]]['status']['name']}): work in progress goes first")
    def is_step(k):  # a child of the step epic; '*' or True: of any epic
        p = f[k].get('parent') or {}
        return p.get('fields', {}).get('issuetype', {}).get('name') == 'Epic' and epic_steps in (True, '*', p.get('key'))
    steps = [k for k in cards if epic_steps and is_step(k)]
    rel = lambda k: {(l.get('inwardIssue') or l.get('outwardIssue'))['key'] for l in f[k]['issuelinks'] if l['type']['name'] == 'Relates'}
    for t in cards:
        if t in steps or wip(t) < 2: continue  # work in progress outranks the step rule
        mine = [s for s in steps if s in rel(t)]
        if not mine: continue
        s = mine[0]  # steps is in rank order, so this is the earliest step it relates to
        nxt = next((x for x in steps if pos[x] > pos[s]), None)
        if pos[t] < pos[s]: out.append(f'- {t} is ranked above {s}, the step that should close it')
        elif nxt and pos[t] > pos[nxt]: out.append(f'- {t} is ranked below the next step {nxt}; it belongs just below {s}, the step that should close it')
    for k in cards:
        higher = [j for j in cards[pos[k] + 1:] if pri(j) < pri(k) and wip(j) <= wip(k)]  # work in progress outranks priority (rule 1)
        if higher: out.append(f"- {k} ({f[k]['priority']['name']}) is ranked above {higher[0]} ({f[higher[0]]['priority']['name']}): park it lower or raise its priority")
    last_card = max((keys.index(k) for k in cards), default=-1)
    out += [f'- epic {k} is ranked above cards; epics go last' for k in keys if epic(k) and keys.index(k) < last_card]
    return out

def _walk(n):
    if isinstance(n, dict):
        yield n
        for c in n.get('content', []): yield from _walk(c)
def text(node):  # the agile API returns wiki text, v3 returns ADF, GitHub a string
    return node if isinstance(node, str) else ' '.join(x.get('text') or (x.get('attrs') or {}).get('url', '') for x in _walk(node))

# shortcut: fenced blocks are skipped, so a path only inside a pasted log or snippet is missed; scan them if tickets lean on that.
FENCED = re.compile(r'```.*?```|\{(code|noformat)[^}]*\}.*?\{\1\}', re.S)
SPAN = re.compile(r'\{\{(.+?)\}\}|`([^`\n]+)`')
BARE_PATH = re.compile(r'(?<![\w/.-])(?:[\w.-]+/)+[\w.-]+\.[A-Za-z]\w*(?::\d+)?')

def code_named(desc):
    """The code a ticket names (SKILL.md step 2 maps it): Jira wiki {{…}}, markdown `…`, ADF code marks, and bare paths in text descriptions.
    Command spans (`pr open`) stay in: some duplicates share only those (SW-1206 / SW-1197)."""
    if isinstance(desc, dict):
        found = [n['text'] for n in _walk(desc) if n.get('text') and any(m.get('type') == 'code' for m in n.get('marks', []))]
    else:
        s = re.sub(r'https?://\S+', ' ', FENCED.sub(' ', desc or ''))
        s = re.sub(r'\\([^\w\s]|_)', r'\1', s)  # the agile API's wiki text escapes - _ { } as \- \_ \{ \}
        found = [a or b for a, b in SPAN.findall(s)] + BARE_PATH.findall(SPAN.sub(' ', s))
    return list(dict.fromkeys(x.strip() for x in found if x.strip()))

code_lines = lambda keys, f, url: [f"- [{k}]({url(k)}): {', '.join(c)}" for k in keys if (c := code_named(f[k].get('description')))]

def group_of(comments, lead, ref_re):
    """Members named by the lead's newest group comment (SKILL.md step 5), or None when it leads no group.
    A newer "Superseded (triage …)" comment ends the group."""
    marks = [t for c in comments if (t := text(c.get('body') or '').strip()).startswith(('Grouped PR (', 'Superseded ('))]
    if not marks or marks[-1].startswith('Superseded'): return None
    members = marks[-1].split(' for ', 1)[-1].split('One commit per ticket')[0]  # a note after the template text names no members
    return list(dict.fromkeys(m for m in re.findall(ref_re, members) if m != lead))

work_type = lambda fields: 'bugfix' if fields['issuetype']['name'] == 'Bug' else 'feature'  # next-wave's --work-type
def mixed_members(lead, members, f):
    """Open members whose work type differs from the lead's (SW-1422): a group runs under its lead's stages."""
    return [m for m in members if m in f and work_type(f[m]) != work_type(f[lead])]

def link_text(l, open_keys):
    o = l.get('outwardIssue') or l.get('inwardIssue')
    verb = l['type'].get('outward' if 'outwardIssue' in l else 'inward') or ('blocked by' if l['type']['name'] == 'Blocks' else l['type']['name'])
    return f"{verb} {o['key']}" + ('' if o['key'] in open_keys else ' (closed)')

def checks(keys, f, epic_steps, ref_re):
    """Order problems (blocked above its open blocker, plus placement()) and "Depends on" refs with no "blocks" link."""
    rank = {k: n for n, k in enumerate(keys)}
    blockers = {k: [l['inwardIssue']['key'] for l in f[k]['issuelinks'] if l['type']['name'] == 'Blocks' and 'inwardIssue' in l] for k in keys}
    order = [f'- {k} is ranked above {b}, which blocks it' for k in keys for b in blockers[k] if b in rank and rank[k] < rank[b]]  # a blocker not in rank is done
    order += placement(keys, f, epic_steps)
    unlinked = []
    for k in keys:
        repo = k.split('#')[0]  # GitHub: a bare #N is in the issue's own repo
        deps = {repo + m if m.startswith('#') else m for s in re.findall(r'Depends on:?(.{0,200})', text(f[k]['description'] or {})) for m in re.findall(ref_re, s)}
        unlinked += [f'- {k} says it depends on {d}, but there is no "blocks" link' for d in sorted(deps) if d != k and d in rank and d not in blockers[k]]
    return order, unlinked

no_component = lambda keys, f: [k for k in keys if not f[k].get('components') and f[k]['issuetype']['name'] != 'Epic']

def unplaced(keys, f, new, groups):
    """(ticket, reasons) for each To Do ticket in `new` that filing did not place (SW-1588). groups: {lead: members}."""
    epic = lambda k: f[k]['issuetype']['name'] == 'Epic'
    pri = lambda k: PRI.get(f[k]['priority']['name'], 2)
    todo = lambda k: f[k]['status']['statusCategory']['key'] == 'new'
    out = []
    for k in new:
        if not todo(k) or epic(k): continue
        above = keys[:keys.index(k)]
        links = lambda way: [l[way]['key'] for l in f[k]['issuelinks'] if l['type']['name'] == 'Blocks' and way in l]
        why = [] if f[k].get('components') else ['no component']
        lower = next((j for j in above if epic(j) or (todo(j) and pri(j) > pri(k))), None)
        if lower: why.append(f"ranked below {lower} ({'epic' if epic(lower) else f[lower]['priority']['name']})")
        why += [f'ranked above {b}, which blocks it' for b in links('inwardIssue') if b in keys and b not in above]
        why += [f'ranked below {b}, which it blocks' for b in links('outwardIssue') if b in above]
        why += [f'its group lead {lead} has started without it' for lead, m in groups.items() if k in m and not todo(lead)]
        if why: out.append((k, why))
    return out

RUN_FILED = re.compile(r'\*Workspace:\*')  # the issues guide's body field: **Workspace:** in markdown, *Workspace:* in Jira wiki
def run_filed_weeks(issues, today, weeks=6):
    """(Monday, run-filed, all created) for each of the last `weeks` weeks, oldest first (SW-1399)."""
    mondays = [today - dt.timedelta(days=today.weekday(), weeks=n) for n in range(weeks - 1, -1, -1)]
    rows = {m: [0, 0] for m in mondays}
    for i in issues:
        d = _jc.jira_time(i['fields']['created']).date()
        row = rows.get(d - dt.timedelta(days=d.weekday()))
        if row:
            row[0] += bool(RUN_FILED.search(text(i['fields'].get('description') or '')))
            row[1] += 1
    return [(m, *rows[m]) for m in mondays]

GH_REF = r'(?:[\w.-]+/[\w.-]+)?#\d+'
def gh_fields(nodes, components):
    """Projects (v2) items in board order, as the Jira fields placement() and checks() read. Priority and
    work-in-progress status are labels (`priority:high`, `status: in review`: what werkmeister's status moves write)."""
    f = {}
    for node in nodes:
        i = node.get('content') or {}
        if 'number' not in i or i['state'] != 'OPEN': continue  # a PR or draft (no Issue fields), or closed
        labels = [l['name'] for l in i['labels']['nodes']]
        tag = lambda p: next((l[len(p):].strip() for l in labels if l.lower().startswith(p)), None)
        status, pri = tag('status:'), tag('priority:')
        ref = lambda x: f"{x['repository']['nameWithOwner']}#{x['number']}"
        f[ref(i)] = {
            'summary': i['title'], 'url': i['url'], 'description': i['body'],
            'status': {'name': status.title() if status else 'Open',
                       'statusCategory': {'key': 'indeterminate' if status and status.lower() in WIP else 'new'}},
            'priority': {'name': pri.title() if pri else 'Medium'},
            'issuetype': {'name': 'Epic' if i['subIssues']['totalCount'] else (i.get('issueType') or {}).get('name') or 'Issue'},
            'parent': None,  # the --epic-steps rule reads "relates to" links, which GitHub doesn't have
            'issuelinks': [{'type': {'name': 'Blocks'}, 'inwardIssue': {'key': ref(b)}} for b in i['blockedBy']['nodes']],
            'components': [{'name': l} for l in labels if l in components], 'labels': labels,
            'created': i['createdAt'], 'updated': i['updatedAt'],
            # shortcut: updatedAt stands in for the status-change time; read the label's timeline event if In Review ages mislead.
            'statuscategorychangedate': i['updatedAt'],
        }
    return f

PROP = 'werkmeister.triage'  # SW-1409: a Jira project's last-triage mark is a project property, so every machine reads one mark
def _local(path):
    return open(path).read().strip() if os.path.exists(path) else None

def write_mark(put, project, stamp, local):
    """PUT the mark on the project. Jira can refuse it (setting a project property needs Administer Projects):
    then keep it in the local file, as before SW-1409, and warn."""
    try:
        put(f'/rest/api/3/project/{project}/properties/{PROP}', {'last_triage': stamp})
        return True
    except (urllib.error.URLError, OSError) as e:
        print(f'warning: Jira did not take the last-triage mark ({e}); kept it in {local}', file=sys.stderr)
        os.makedirs(os.path.dirname(local), exist_ok=True)
        open(local, 'w').write(stamp)
        return False

def read_mark(get, put, project, local):
    """The later of the project property's mark and a local one (a refused write left it there); with no property
    yet, the local mark is carried over to it once. None when neither exists."""
    old = _local(local)
    try:
        prop = get(f'/rest/api/3/project/{project}/properties/{PROP}')['value']['last_triage']
    except urllib.error.HTTPError as e:
        if e.code != 404:
            print(f'warning: could not read the last-triage mark from Jira ({e}); using {local}', file=sys.stderr)
            return old
        if old and write_mark(put, project, old, local):
            os.remove(local)
        return old
    return max((s for s in (prop, old) if s), key=_jc.jira_time)

if a.self_test:
    def mk(status='To Do', pri='Medium', typ='Task', step=False, rel=()):
        return {'status': {'name': status}, 'priority': {'name': pri}, 'issuetype': {'name': typ},
                'parent': {'fields': {'issuetype': {'name': 'Epic'}}} if step else None,
                'issuelinks': [{'type': {'name': 'Relates'}, 'outwardIssue': {'key': r}} for r in rel]}
    ok = {'A': mk('In Review'), 'W': mk('In Progress'), 'H': mk(pri='Highest'), 'S1': mk(step=True), 'T1': mk(rel=['S1']), 'S2': mk(step=True), 'T2': mk(rel=['S2']),
          'P': mk(pri='Low'), 'E': mk(typ='Epic')}
    assert placement(list(ok), ok, True) == [], placement(list(ok), ok, True)
    bad = {'T1': mk(rel=['S1']), 'S1': mk(step=True), 'S2': mk(step=True), 'P': mk(pri='Low'), 'E': mk(typ='Epic'),
           'T2': mk(rel=['S1']), 'A': mk('In Review'), 'Q': mk()}
    got = '\n'.join(placement(list(bad), bad, True))
    generic = ('A (In Review) is ranked below T1', 'P (Low) is ranked above T2', 'epic E is ranked above cards')
    steps = ('T1 is ranked above S1', 'T2 is ranked below the next step S2')
    for want in generic + steps:
        assert want in got, f'missing {want!r} in:\n{got}'
    got = '\n'.join(placement(list(bad), bad, False))  # a project with no step rule: generic findings only
    for want in generic:
        assert want in got, f'missing {want!r} in:\n{got}'
    for unwanted in steps:
        assert unwanted not in got, f'step rule ran without --epic-steps: {unwanted!r} in:\n{got}'
    for s in ('S1', 'S2'): bad[s]['parent']['key'] = 'STEPS'
    assert '\n'.join(placement(list(bad), bad, 'STEPS')) == '\n'.join(placement(list(bad), bad, True))
    got = '\n'.join(placement(list(bad), bad, 'OTHER'))  # children of another epic aren't steps (SW-1122 under SW-1076 read as a SW-179 step)
    for unwanted in steps:
        assert unwanted not in got, f'a child of another epic read as a step: {unwanted!r} in:\n{got}'
    ref = r'\bSW-\d+\b'
    say = lambda t: {'body': t}
    assert group_of([say('Grouped PR (triage 1): SW-1 leads one workspace and one PR for SW-2, SW-3.'), say('noise SW-9'),
                     say('Grouped PR (triage 2): SW-1 leads one workspace and one PR for [https://x/browse/SW-2|https://x/browse/SW-2|smart-link], SW-4.')], 'SW-1', ref) == ['SW-2', 'SW-4']
    assert group_of([say('Grouped PR (triage 1): SW-1 leads … for SW-2.'), say('Superseded (triage 2): no longer leads; see the newest Grouped PR comment on SW-5')], 'SW-1', ref) is None
    assert group_of([], 'SW-1', ref) is None
    assert group_of([say('Grouped PR (triage 3): SW-1 leads one workspace and one PR for SW-2. One commit per ticket so each can be reverted alone. (SW-7 shipped in PR #9.)')], 'SW-1', ref) == ['SW-2']
    def card(status='To Do', pri='Medium', typ='Task', comp='gate', **links):
        return {**mk(status, pri, typ), 'components': [{'name': comp}] if comp else [],
                'issuelinks': [{'type': {'name': 'Blocks'}, way: {'key': o}} for way, o in links.items()]}
    ub = {'W': card('In Progress'), 'OK': card(), 'NC': card(comp=''), 'B1': card(inwardIssue='B2'), 'B2': card(outwardIssue='B1'),
          'M': card(), 'L': card(pri='Low'), 'LOW': card(), 'E': card(typ='Epic'), 'LAST': card(pri='Low', outwardIssue='OK')}
    for k in ub: ub[k]['status']['statusCategory'] = {'key': 'indeterminate' if k == 'W' else 'new'}
    assert unplaced(list(ub), ub, list(ub), {'W': ['M']}) == [
        ('NC', ['no component']), ('B1', ['ranked above B2, which blocks it']), ('B2', ['ranked below B1, which it blocks']),
        ('M', ['its group lead W has started without it']), ('LOW', ['ranked below L (Low)']),
        ('LAST', ['ranked below E (epic)', 'ranked below OK, which it blocks'])], unplaced(list(ub), ub, list(ub), {'W': ['M']})
    typed = {k: {'issuetype': {'name': t}} for k, t in (('L', 'Task'), ('S', 'Story'), ('B', 'Bug'), ('B2', 'Bug'))}
    assert mixed_members('L', ['S', 'B', 'GONE'], typed) == ['B']  # a Story is feature work too; a closed member isn't judged
    assert mixed_members('B', ['B2', 'L', 'S'], typed) == ['L', 'S']

    # GitHub: a canned `gh api graphql` page in board order, through the same checks
    def item(n, labels=(), blocked=(), subs=0, state='OPEN', body=''):
        r = {'nameWithOwner': 'o/r'}
        return {'content': {'number': n, 'url': f'https://github.com/o/r/issues/{n}', 'title': f't{n}', 'state': state, 'body': body,
                            'createdAt': '2026-11-01T00:00:00Z', 'updatedAt': '2026-11-02T00:00:00Z', 'repository': r, 'issueType': {'name': 'Task'},
                            'labels': {'nodes': [{'name': l} for l in labels]}, 'subIssues': {'totalCount': subs},
                            'blockedBy': {'nodes': [{'number': b, 'repository': r} for b in blocked]}}}
    page = {'data': {'organization': {'projectV2': {'items': {'pageInfo': {'hasNextPage': False}, 'nodes': [
        item(1, ['gate'], blocked=[2]), item(2, ['gate']), item(3, ['priority:low', 'gate']), item(4, ['gate'], body='Depends on #2'),
        item(5, ['status: in review', 'gate']), item(6, subs=2), item(7), {'content': {}}, item(9, ['gate'], state='CLOSED')]}}}}}
    gf = gh_fields(page['data']['organization']['projectV2']['items']['nodes'], {'gate'})
    assert list(gf) == [f'o/r#{n}' for n in (1, 2, 3, 4, 5, 6, 7)], list(gf)  # the PR item and the closed issue are dropped
    assert gf['o/r#3']['components'] == [{'name': 'gate'}] and gf['o/r#5']['status']['statusCategory']['key'] == 'indeterminate', gf
    order, unlinked = checks(list(gf), gf, False, GH_REF)
    got = '\n'.join(order + unlinked)
    for want in ('o/r#1 is ranked above o/r#2, which blocks it', 'o/r#5 (In Review) is ranked below o/r#1',
                 'o/r#3 (Low) is ranked above o/r#4', 'epic o/r#6 is ranked above cards',
                 'o/r#4 says it depends on o/r#2, but there is no "blocks" link'):
        assert want in got, f'missing {want!r} in:\n{got}'
    assert no_component(list(gf), gf) == ['o/r#7'], no_component(list(gf), gf)

    # the last-triage mark on a fake Jira project property (SW-1409); a refused PUT keeps it in the local file
    import tempfile
    props, url = {}, f'/rest/api/3/project/SW/properties/{PROP}'
    def fget(p):
        if p not in props: raise urllib.error.HTTPError(p, 404, 'Not Found', {}, None)
        return {'value': props[p]}
    def fput(p, body): props[p] = body
    def refuse(p, body): raise urllib.error.HTTPError(p, 403, 'Forbidden', {}, None)
    with tempfile.TemporaryDirectory() as d:
        local = os.path.join(d, 'triage', 'SW-last-triage')
        assert read_mark(fget, fput, 'SW', local) is None
        assert write_mark(fput, 'SW', '2026-12-01T00:00:00+00:00', local) and props[url] == {'last_triage': '2026-12-01T00:00:00+00:00'}
        assert read_mark(fget, fput, 'SW', local) == '2026-12-01T00:00:00+00:00' and not os.path.exists(local)
        props.clear()
        os.makedirs(os.path.dirname(local))
        open(local, 'w').write('2026-11-20T09:00:00+00:00')
        assert read_mark(fget, fput, 'SW', local) == '2026-11-20T09:00:00+00:00'  # carried over once, then gone
        assert props[url] == {'last_triage': '2026-11-20T09:00:00+00:00'} and not os.path.exists(local)
        assert write_mark(refuse, 'SW', '2026-12-02T00:00:00+00:00', local) is False and _local(local) == '2026-12-02T00:00:00+00:00'
        props.clear()
        assert read_mark(fget, refuse, 'SW', local) == '2026-12-02T00:00:00+00:00' and os.path.exists(local)  # refused: stays local
        props[url] = {'last_triage': '2026-11-20T09:00:00+00:00'}  # an older property doesn't hide a newer refused mark
        assert read_mark(fget, refuse, 'SW', local) == '2026-12-02T00:00:00+00:00'
        props[url] = {'last_triage': '2026-12-03T09:00:00+00:00'}
        assert read_mark(fget, refuse, 'SW', local) == '2026-12-03T09:00:00+00:00'

    # code named: Jira wiki, GitHub markdown, ADF, and a ticket with none
    wiki = 'Seeds with {{seedDashboardHome}} from {{apps/cli/src/commands/serve.ts:57}}, again {{seedDashboardHome}}.'
    assert code_named(wiki) == ['seedDashboardHome', 'apps/cli/src/commands/serve.ts:57'], code_named(wiki)
    escaped = r'{{serve \-\-dashboard}} calls {{signal\_from}} in stages/01\_scope/output/scope.md'  # as the agile API sends it
    assert code_named(escaped) == ['serve --dashboard', 'signal_from', 'stages/01_scope/output/scope.md'], code_named(escaped)
    md = ('`pr open` reruns packages/x/y.ts and apps/x/schema.graphql; see https://example.com/a/b.md\n'
          '```\nlog at packages/z/hidden.ts\n```\n{code}packages/z/also.ts{code}')
    assert code_named(md) == ['pr open', 'packages/x/y.ts', 'apps/x/schema.graphql'], code_named(md)
    adf = {'type': 'doc', 'content': [{'type': 'paragraph', 'content': [
        {'type': 'text', 'text': 'calls '}, {'type': 'text', 'text': 'signalFrom', 'marks': [{'type': 'code'}]}]}]}
    assert code_named(adf) == ['signalFrom'], code_named(adf)
    assert code_named('Make a scratch Projects board by hand, 1/2.5 of it.') == [] and code_named(None) == []
    named = {'K-1': {'description': wiki}, 'K-2': {'description': 'no code here'}}
    assert code_lines(['K-1', 'K-2'], named, lambda k: k) == ['- [K-1](K-1): seedDashboardHome, apps/cli/src/commands/serve.ts:57']

    # run-filed tickets per week (SW-1399): markdown and wiki Workspace: fields count, others only as created
    filed = lambda created, desc=None: {'fields': {'created': created, 'description': desc}}
    weeks = run_filed_weeks([filed('2026-12-01T10:00:00.000-0800', '- **Workspace:** sw-1 (post-mortem)'),
                             filed('2026-11-30T00:30:00.000+0000', '* *Workspace:* sw-2 (03_implement)'),
                             filed('2026-11-24T09:00:00.000+0000', 'Filed by hand; the workspace is mentioned.'),
                             filed('2026-11-25T09:00:00.000+0000'),
                             filed('2026-10-01T09:00:00.000+0000', '**Workspace:** too old')], dt.date(2026, 12, 2), weeks=2)
    assert weeks == [(dt.date(2026, 11, 23), 0, 2), (dt.date(2026, 11, 30), 2, 2)], weeks
    print('self-test ok')
    sys.exit(0)

# SW-1353: beside config.yaml, where the CLI keeps its state (sandboxHome()) (Jira credentials come from the environment, see jira_creds.py)
STATE = os.path.join(os.path.dirname(os.path.expanduser(os.environ.get('WERKMEISTER_CONFIG_FILE') or '~/.werkmeister/config.yaml')), 'triage')
MARK = os.path.join(STATE, f'{a.project}-last-triage')
OLD_MARK = os.path.expanduser(f'~/.cache/backlog-triage/{a.project}-last-triage')
# carry the old mark over once, so the next report isn't all new; a relocated config is a scratch run: leave it
if not os.environ.get('WERKMEISTER_CONFIG_FILE') and os.path.exists(OLD_MARK) and not os.path.exists(MARK):
    os.makedirs(STATE, exist_ok=True)
    shutil.move(OLD_MARK, MARK)
now = dt.datetime.now(dt.timezone.utc)
if a.tracker == 'jira':
    BASE, EMAIL, TOKEN = _jc.jira_creds()
    H = {'Authorization': 'Basic ' + base64.b64encode(f"{EMAIL}:{TOKEN}".encode()).decode(), 'Accept': 'application/json'}
    get = lambda p: json.load(urllib.request.urlopen(urllib.request.Request(BASE + p, headers=H), timeout=30))
    put = lambda p, body: urllib.request.urlopen(urllib.request.Request(
        BASE + p, method='PUT', data=json.dumps(body).encode(), headers={**H, 'Content-Type': 'application/json'}), timeout=30).read()
    mark_get = lambda: read_mark(get, put, a.project, MARK)
    mark_set = lambda stamp: write_mark(put, a.project, stamp, MARK)
else:  # GitHub keeps the local file
    mark_get = lambda: _local(MARK)
    def mark_set(stamp):
        os.makedirs(os.path.dirname(MARK), exist_ok=True)
        open(MARK, 'w').write(stamp)
if a.mark:
    mark_set(now.isoformat())
    sys.exit(f'triage marked done at {now:%Y-%m-%d %H:%M} UTC')

when = _jc.jira_time  # keeps Jira's -0700 offset, on Python 3.9 too

if a.tracker == 'github':
    Q = ('query($owner:String!,$n:Int!,$after:String){organization(login:$owner){projectV2(number:$n){items(first:100,after:$after){'
         'pageInfo{hasNextPage endCursor} nodes{content{... on Issue{number url title state body createdAt updatedAt '
         'repository{nameWithOwner} issueType{name} labels(first:50){nodes{name}} subIssues(first:1){totalCount} '
         'blockedBy(first:50){nodes{number repository{nameWithOwner}}}}}}}}}}')
    # shortcut: org-owned boards only (projects: documents board.id as a Projects number owned by org); add user(login:) when a user board is configured.
    nodes, after = [], None
    while True:
        r = subprocess.run(['gh', 'api', 'graphql', '-f', f'query={Q}', '-f', f'owner={a.owner}', '-F', f'n={a.board}']
                           + (['-f', f'after={after}'] if after else []), capture_output=True, text=True)
        if r.returncode: sys.exit(f'gh api graphql failed: {r.stderr.strip()} (a Projects board needs the read:project scope: gh auth refresh -s read:project)')
        items = json.loads(r.stdout)['data']['organization']['projectV2']['items']
        nodes += items['nodes']
        if not items['pageInfo']['hasNextPage']: break
        after = items['pageInfo']['endCursor']
    f = gh_fields(nodes, {c.strip() for c in a.components.split(',') if c.strip()})  # board order = rank
    ref_re = GH_REF
else:
    # Open issues in board order (board order = rank)
    F = 'summary,status,priority,issuetype,created,updated,statuscategorychangedate,issuelinks,description,parent,components,labels' + (',comment' if a.details or a.unplaced else '')
    jql = urllib.parse.quote('statusCategory != Done')
    issues, start = [], 0
    while True:
        page = get(f'/rest/agile/1.0/board/{a.board}/issue?jql={jql}&fields={F}&maxResults=100&startAt={start}')
        issues += page['issues']
        start += len(page['issues'])
        if start >= page['total'] or not page['issues']: break
    f = {i['key']: i['fields'] for i in issues}
    ref_re = rf'\b{a.project}-\d+\b'
rank = {k: n for n, k in enumerate(f)}
cat = lambda k: f[k]['status']['statusCategory']['key']  # new / indeterminate / done
comp = lambda k: ', '.join(c['name'] for c in f[k].get('components') or [])  # the grouping key (SKILL.md § Components)
machine = lambda k: ', '.join(l[5:] for l in f[k].get('labels') or [] if l.lower().startswith('wave-'))  # WAVE_LABEL_PREFIX in core's wave_machine.ts
link = lambda k: f[k].get('url') or f'{BASE}/browse/{k}'
row = lambda k: f"| [{k}]({link(k)}) | {f[k]['issuetype']['name']} | {f[k]['priority']['name']} | {f[k]['status']['name']} | {comp(k)} | {f[k]['summary'][:80]} |"
HEAD = '| Key | Type | Priority | Status | Component | Summary |\n|---|---|---|---|---|---|'

stamp = mark_get()
since = when(stamp) if stamp else now - dt.timedelta(days=7)
new = [k for k in rank if when(f[k]['created']) > since and f[k]['issuetype']['name'] != 'Epic']

groups_on = lambda: {k: m for k in rank if (m := group_of((f[k].get('comment') or {}).get('comments', []), k, ref_re)) is not None}
if a.unplaced:
    left = unplaced(list(rank), f, new, groups_on())
    print(f'{len(left)} new tickets to place in {a.project}, created since {since:%Y-%m-%d %H:%M} UTC')
    for k, why in left:
        print(f"- [{k}]({link(k)}) {f[k]['summary']} ({f[k]['issuetype']['name']}, {f[k]['priority']['name']}): {'; '.join(why)}. "
              f"Component: {comp(k) or 'none'}. Links: {'; '.join(link_text(l, rank) for l in f[k]['issuelinks']) or 'none'}. Machine: {machine(k) or 'none'}")
    if left: print('Board order, epics left out: ' + ' '.join(k for k in rank if f[k]['issuetype']['name'] != 'Epic'))
    sys.exit(0)

order, unlinked = checks(list(rank), f, a.epic_steps, ref_re)

review = [k for k in rank if f[k]['status']['name'].lower() == 'in review'
          and now - when(f[k]['statuscategorychangedate']) > dt.timedelta(days=a.review_days)]
stale = [k for k in rank if cat(k) == 'new' and now - when(f[k]['updated']) > dt.timedelta(days=a.stale_days)]

sec = lambda title, ks: f"\n## {title} ({len(ks)})\n\n" + (HEAD + '\n' + '\n'.join(map(row, ks)) if ks else 'None.') + '\n'
lst = lambda title, xs: f"\n## {title} ({len(xs)})\n\n" + ('\n'.join(xs) if xs else 'None.') + '\n'
md = (f"# {a.project} backlog check, {now:%Y-%m-%d}\n\n{len(rank)} open issues. "
      f"Last triage: {since:%Y-%m-%d}.\n"
      + sec('New since last triage: place on the board', new)
      + lst('Code named in new tickets', code_lines(new, f, link))
      + sec('No component: assign one', no_component(list(rank), f))
      + lst('Order problems', order)
      + lst('Dependencies written in the description but not linked', unlinked)
      + sec(f'In Review for over {a.review_days} days', review)
      + sec(f'To Do with no update for {a.stale_days}+ days', stale))

if a.tracker == 'jira':  # SW-1399: how many tickets runs and post-mortems file, the count the filing bar should bring down
    oldest = run_filed_weeks([], now.date())[0][0]
    jq = urllib.parse.quote(f'project = {a.project} AND created >= "{oldest}" ORDER BY created')
    found, token = [], None
    while True:
        page = get(f'/rest/api/2/search/jql?jql={jq}&fields=created,description&maxResults=100'
                   + (f'&nextPageToken={urllib.parse.quote(token)}' if token else ''))
        found += page.get('issues', [])
        token = page.get('nextPageToken')
        if not token: break
    md += ('\n## Run-filed tickets per week (Workspace: field in the body)\n\n| Week of | Run-filed | All created |\n|---|---|---|\n'
           + '\n'.join(f'| {m} | {r} | {c} |' for m, r, c in run_filed_weeks(found, now.date())) + '\n')
if a.details:
    open_keys = set(rank)
    board = [f"| {n} | [{k}]({link(k)}) | {f[k]['issuetype']['name']} | {f[k]['priority']['name']} | {f[k]['status']['name']} | {comp(k)} | {machine(k)} | {f[k]['summary'][:90]} | "
             + '; '.join(link_text(l, open_keys) for l in f[k]['issuelinks']) + ' |' for n, k in enumerate(rank, 1)]
    md += (f"\n## Board order ({len(board)})\n\n| # | Key | Type | Priority | Status | Component | Machine | Summary | Links |\n|---|---|---|---|---|---|---|---|---|\n"
           + '\n'.join(board) + '\n')
    groups = []
    for k, m in groups_on().items():
        shipped = [x for x in m if x not in open_keys]
        mixed = ', '.join(f"{x} ({f[x]['issuetype']['name']})" for x in mixed_members(k, m, f))
        groups.append(f"- {k} ({comp(k)}, {len(m) + 1} tickets) ← {', '.join(m)}" + (f"; machine: {machine(k)}" if machine(k) else '') + (f"; closed, drop from the group: {', '.join(shipped)}" if shipped else '')
                      + (f"; mixed work types ({work_type(f[k])} lead): {mixed}: split it (SKILL.md step 3)" if mixed else ''))
    md += lst('Open groups (newest Grouped PR comment on each lead)', groups)
    md += f"\n## New tickets in full ({len(new)})\n" + ''.join(
        f"\n### [{k}]({link(k)}) {f[k]['summary']}\n\n{f[k]['issuetype']['name']}, {f[k]['priority']['name']}, {f[k]['status']['name']}, component: {comp(k) or 'none'}. "
        f"Links: {'; '.join(link_text(l, open_keys) for l in f[k]['issuelinks']) or 'none'}.\n\n{text(f[k]['description'] or '').strip()[:6000]}\n" for k in new)
if a.out:
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    open(a.out, 'w').write(md)
print(md)
if a.verify:
    if order or unlinked: sys.exit(f'not marked: {len(order)} order problems, {len(unlinked)} unlinked dependencies')
    mark_set(now.isoformat())
    print(f'clean; triage marked done at {now:%Y-%m-%d %H:%M} UTC')
if a.notify:
    n = len(new) + len(order) + len(unlinked) + len(review) + len(stale)
    msg = f'{len(new)} new, {len(order)} order, {len(unlinked)} unlinked, {len(review)} review, {len(stale)} stale'
    subprocess.run(['osascript', '-e', f'display notification "{msg}" with title "{a.project} backlog: {n} to look at"'])
