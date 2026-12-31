/**
 * The one set of fakes for fixtures and core tests (SW-427): a fake `gh` and `docker` that read their
 * world from plain files beside them and log each call. `seedFixture` and `withFakeGh` both write them, so a gh verb added
 * here reaches every test. They stay generated text, not files in a folder: the CLI bundles core,
 * so a folder read at runtime would be missing from the published build.
 */

import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";

import { projectName } from "./compose.js";
import { type FakeCard, fakeBoard } from "./fixture_fake_board.js";
import { LABEL_PREFIX } from "./slots.js";

/** What the fakes answer. Absent fields take the defaults in FAKE_SH. */
export interface FakeWorld {
  /** `gh issue view` prints it as JSON; null or absent exits 1 ("could not resolve"). */
  issue?: unknown;
  /** `gh auth status` exit code. */
  auth?: number;
  /** `gh repo view` exit code. */
  repoView?: number;
  /** Labels the repo has: `issue edit --add-label` fails for any other; `label create` adds one. */
  labels?: string[];
  /** `gh project item-list` prints `{ items }`. */
  items?: unknown[];
  /** `gh issue list` prints these, for every repo. */
  issues?: unknown[];
  /** `gh pr create` exit code (SW-1197); 0 prints `prUrl`. */
  prCreate?: number;
  /** `gh pr create` prints it. */
  prUrl?: string;
  /** `gh pr view` reports this state (default `OPEN`); `MERGED` adds a merge commit (SW-482). Every view has `createdAt` 2026-01-02T03:04:05Z, a merged one `mergedAt` 2026-01-02T04:05:06Z (SW-779). */
  prState?: string;
  /** The merge commit a `MERGED` `gh pr view` reports (default 40 zeros, which no tag contains) (SW-1174). */
  mergeSha?: string;
  /** `gh pr view`'s `mergeable` (default `MERGEABLE`), e.g. `CONFLICTING` for pr watch's conflict wake (SW-922). */
  mergeable?: string;
  /** The PR's place in the merge queue (default: in none) (SW-1507). */
  queuePosition?: number;
  /** The PR's GraphQL `timelineItems` nodes (default none) (SW-1211). */
  timeline?: unknown[];
  /** The Changesets version PR behind every release tag, and when it was queued (default: none) (SW-1211). */
  versionPr?: { url: string; queuedAt: string };
  /** `gh pr view`'s `files`, as paths (default none) (SW-959). */
  prFiles?: string[];
  /** `gh pr view`'s `headRefOid` (default `""`). */
  headRefOid?: string;
  /** Set: `headRefOid` is this bare repo's branch head at each view, so it follows `pr open`'s and `pr push`'s pushes (SW-922). */
  headOrigin?: { gitDir: string; branch: string };
  /** `gh api repos/…/rules/branches/…` prints these (the base's active rules); default none. */
  rules?: unknown[];
  /** Containers running at the start, to the gate's `ps --format {{.Names}}…` and the fake Engine. */
  running?: string[];
  /** `docker inspect` lines (`feature\tworkdir\tstartedAt\tmemory\tnanoCpus\texecs[\tservice]`) the scheduler reads as running features (SW-685). */
  containers?: string[];
  /** Set: `docker exec` runs its last argument (the gate row's command) with `sh -c` here and exits with its code. Absent: exit 0. */
  execCwd?: string;
}

export interface Fakes {
  gh: string;
  docker: string;
  /** One line per gh call (`calls`, the name withFakeGh tests read). */
  ghLog: string;
  dockerLog: string;
}

// `compose up`'s containers, as `name service role slot feature memory nanoCpus` rows: the services named, with what
// they depend on unless `--no-deps`, or every one behind no profile. It reads generate.ts's own layout, not any YAML.
// Only a service with a feature label counts, as for the real scheduler (SW-1652).
const COMPOSE_UP_AWK = `
function val(x) { gsub(/["\\047]/, "", x); return x }
function size(x) { return (x + 0) * (x ~ /[gG]/ ? 1073741824 : x ~ /[mM]/ ? 1048576 : x ~ /[kK]/ ? 1024 : 1) }
function up(s,   d, i, n) {
  if (!(s in feature) || seen[s]++) return
  n = nodeps ? 0 : split(deps[s], d, " ")
  for (i = 1; i <= n; i++) up(d[i])
  printf "%s\\t%s\\t%s\\t%s\\t%s\\t%.0f\\t%.0f\\n", name[s], s, (s in role) ? role[s] : "app", (s in slot) ? slot[s] : 1, feature[s], mem[s], cpus[s] * 1e9
}
/^[^ #]/ { on = ($1 == "services:"); next }
!on || !NF || $1 ~ /^#/ { next }
/^  [^ ]/ { s = val($1); sub(/:$/, "", s); order[++k] = s; next }
/^    [^ ]/ { key = $1 }
key == "container_name:" { name[s] = val($2) }
key == "profiles:" && $2 != "[]" { profiled[s] }
key == "labels:" && $1 == "com.werkmeister.feature:" { feature[s] = val($2) }
key == "labels:" && $1 == "com.werkmeister.role:" { role[s] = val($2) }
key == "labels:" && $1 == "com.werkmeister.slot:" { slot[s] = val($2) }
key == "depends_on:" && /^      [^ ]/ { x = val($1 == "-" ? $2 : $1); sub(/:$/, "", x); deps[s] = deps[s] " " x }
key == "deploy:" && /^        [^ ]/ { part = $1 }
key == "deploy:" && part == "limits:" && $1 == "cpus:" { cpus[s] = val($2) }
key == "deploy:" && part == "reservations:" && $1 == "memory:" { mem[s] = size(val($2)) }
END {
  n = split(names, want, " ")
  if (n) for (i = 1; i <= n; i++) up(want[i])
  else for (i = 1; i <= k; i++) if (!(order[i] in profiled)) up(order[i])
}`;

// Unknown verbs exit 1, so a code path a fake doesn't cover fails loudly (SW-148).
// `pr list` prints nothing: pr open's --jq leaves no URL when no PR is open.
// Only the gate's `ps --format {{.Names}}\t{{.State}}` sees running containers; every other `ps`
// (-q/-aq by label) finds none, so no teardown of a pre-rename project runs on a fake hit. Only the
// scheduler's exact feature-label `ps -q` and its NanoCPUs `inspect` see `containers` (SW-685).
// `compose up`, `stop` and `compose down` change both files, and `created`, which keeps a stopped one (SW-1652).
// POSIX sh, not node: a fixture flow makes dozens of gh/docker calls and a node start was ~100 ms
// each. The world is plain files next to the script (writeFakes), so there is no JSON to parse.
const FAKE_SH = `get() { v=$2; [ -f "$dir/$1" ] && IFS= read -r v < "$dir/$1"; printf '%s' "$v"; }
show() { IFS= read -r v < "$dir/$1"; printf '%s\\n' "$v"; }
out() { printf '%s\\n' "$1"; }
fail() { printf '%s\\n' "$1" >&2; exit 1; }
# Take container $1 out of the state file $2: its rows lead with the name, or with the feature and end with the service.
del() { awk -F'\\t' -v n="$1" '$1 != n && $1 "-" $7 != n' "$dir/$2" > "$dir/$2.$$" && mv "$dir/$2.$$" "$dir/$2"; }
halt() { del "$1" running; del "$1" containers; }
if [ "$tool" = gh ]; then log=calls; else log=docker-calls; fi
# A gate exec logs as \`exec <container> <row command>\`: the inlined with-temp-home script is ~1.5 KB a row (SW-511),
# and the gate's \`-e TURBO_RUN_SUMMARY=true -i\` comes before the container (SW-1101, SW-1552).
if [ "$tool" = docker ] && [ "$1" = exec ]; then for last; do :; done; c=$2; [ "$c" = -e ] && c=$4; [ "$c" = -i ] && c=$5; line="exec $c $last"; else line="$*"; fi
case "$line" in *'
'*) line=$(printf '%s' "$line" | tr '\\n' ' ') ;; esac
printf '%s\\n' "$line" >> "$dir/$log"
if [ "$tool" = gh ]; then
  case "$1 $2" in
    "auth status")
      a=$(get auth 0)
      if [ "$a" = 0 ]; then out '  ✓ Logged in to github.com account octo (keyring)' >&2; else out 'You are not logged into any GitHub hosts.' >&2; fi
      exit "$a" ;;
    "api user") out octo ;;
    "api repos/"*/activity*)
      # When the PR's head was pushed (SW-1420): as the PR opened.
      head=$(get headRefOid "")
      [ -f "$dir/headGitDir" ] && head=$(git -C "$(get headGitDir)" rev-parse --verify -q "refs/heads/$(get headBranch)")
      out "[{\\"after\\":\\"$head\\",\\"timestamp\\":\\"2026-01-02T03:04:05Z\\"}]" ;;
    "api graphql")
      # A release tag's version PR, and a PR's own steps with the times \`pr view\` gives (SW-1211).
      case "$*" in
        *associatedPullRequests*) out "{\\"data\\":{\\"repository\\":{\\"object\\":{\\"associatedPullRequests\\":{\\"nodes\\":$(get versionPr.json '[]')}}}}}"; exit 0 ;;
        *timelineItems*)
          merged=null
          [ "$(get prState OPEN)" = MERGED ] && merged='"2026-01-02T04:05:06Z"'
          out "{\\"data\\":{\\"resource\\":{\\"createdAt\\":\\"2026-01-02T03:04:05Z\\",\\"mergedAt\\":$merged,\\"timelineItems\\":{\\"nodes\\":$(get timeline.json '[]')}}}}"; exit 0 ;;
      esac
      # \`pr hold\`'s read of the PR, and its way out of the queue (SW-1696); \`draft\` is there while the PR is one.
      case "$*" in
        *dequeuePullRequest*) rm -f "$dir/queuePosition"; out '{"data":{}}'; exit 0 ;;
        *isInMergeQueue*)
          draft=false; [ -f "$dir/draft" ] && draft=true
          queued=false; [ -f "$dir/queuePosition" ] && queued=true
          head=$(get headRefOid "")
          [ -f "$dir/headGitDir" ] && head=$(git -C "$(get headGitDir)" rev-parse --verify -q "refs/heads/$(get headBranch)")
          out "{\\"data\\":{\\"resource\\":{\\"id\\":\\"PR_1\\",\\"headRefOid\\":\\"$head\\",\\"state\\":\\"$(get prState OPEN)\\",\\"isDraft\\":$draft,\\"isCrossRepository\\":false,\\"headRefName\\":\\"$(get headBranch me/demo)\\",\\"isInMergeQueue\\":$queued}}}"; exit 0 ;;
      esac
      # The merge queue (SW-1507): the first PR asked about is at \`queuePosition\`, or in no queue.
      case "$*" in *mergeQueueEntry*) ;; *) fail "fake gh: unhandled: $*" ;; esac
      place=$(get queuePosition "")
      out "{\\"data\\":{\\"p0\\":{\\"mergeQueueEntry\\":$([ -n "$place" ] && printf '{"position":%s}' "$place" || printf null)}}}" ;;
    "api "*)
      # The gate's merge row (SW-457), pr watch's inline comments (SW-1510): any other \`gh api\` path still falls through to unhandled.
      case "$2" in */rules/branches/*) show rules.json ;; repos/*/pulls/*/comments) out '[]' ;; *) fail "fake gh: unhandled: $*" ;; esac ;;
    "search prs"|"run list") out '[]' ;;
    "pr list"|"pr comment") ;;
    "pr ready") if [ "$3" = --undo ]; then : > "$dir/draft"; else rm -f "$dir/draft"; fi ;;
    "pr create")
      [ "$(get prCreate 0)" = 0 ] || fail "fake gh: pr create failed (fixture)"
      out "$(get prUrl https://github.com/o/app/pull/1)" ;;
    "pr view")
      state=$(get prState OPEN)
      mergeable=$(get mergeable MERGEABLE)
      head=$(get headRefOid "")
      files=$(get prFiles.json '[]')
      [ -f "$dir/headGitDir" ] && head=$(git -C "$(get headGitDir)" rev-parse --verify -q "refs/heads/$(get headBranch)")
      merge=null
      merged=null
      [ "$state" = MERGED ] && merge="{\\"oid\\":\\"$(get mergeSha 0000000000000000000000000000000000000000)\\"}" && merged='"2026-01-02T04:05:06Z"'
      url=
      [ $# -ge 3 ] && url=$(printf '%s' "$3" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g; s/^/"url":"/; s/$/",/')
      out "{\${url}\\"number\\":1,\\"title\\":\\"fixture\\",\\"state\\":\\"$state\\",\\"headRefName\\":\\"me/demo\\",\\"baseRefName\\":\\"main\\",\\"headRefOid\\":\\"$head\\",\\"mergeCommit\\":$merge,\\"createdAt\\":\\"2026-01-02T03:04:05Z\\",\\"mergedAt\\":$merged,\\"mergeable\\":\\"$mergeable\\",\\"reviewDecision\\":\\"\\",\\"latestReviews\\":[],\\"reviews\\":[],\\"comments\\":[],\\"files\\":$files,\\"statusCheckRollup\\":[]}" ;;
    "repo view") exit "$(get repoView 0)" ;;
    "label create") grep -Fxq -- "$3" "$dir/labels" || printf '%s\\n' "$3" >> "$dir/labels" ;;
    "issue edit")
      if [ "$6" = --add-label ] && ! grep -Fxq -- "$7" "$dir/labels"; then fail "'$7' not found"; fi
      # SW-1304: an assignment sticks, so \`issue view --json assignees\` reads it back.
      [ "$6" = --add-assignee ] && printf '%s\\n' "$7" > "$dir/assignee"; true ;;
    "issue view")
      if [ "$7" = assignees ] && [ -f "$dir/assignee" ]; then IFS= read -r a < "$dir/assignee"; out "{\\"assignees\\":[{\\"login\\":\\"$a\\"}]}"; exit 0; fi
      [ -f "$dir/issue.json" ] || fail "could not resolve"; show issue.json ;;
    "issue list") show issues.json ;;
    "project item-list") show items.json ;;
    "issue close"|"issue comment"|"issue reopen") ;;
    *) fail "fake gh: unhandled: $*" ;;
  esac
else
  case "$1" in
    ps)
      case "$*" in
        *'{{.Names}}'*) while IFS= read -r c; do printf '%s\\trunning\\n' "$c"; done < "$dir/running" ;;
        "ps -q --filter label=com.werkmeister.feature") i=0; while IFS= read -r c; do printf 'c%s\\n' "$i"; i=$((i + 1)); done < "$dir/containers" ;;
      esac ;;
    inspect)
      if [ "$2" = --format ] && case "$3" in *NanoCPUs*) true ;; *) false ;; esac; then cat "$dir/containers"; else out false; fi ;;
    exec)
      if [ -f "$dir/execCwd" ]; then cd -P "$(cat "$dir/execCwd")" 2>/dev/null || exit 1
        # The gate's tail after --clean-home (a test row's \`timeout\` too), else the last argument (SW-1338).
        for a; do [ "$a" != --clean-home ] || { while [ "$1" != --clean-home ]; do shift; done; shift; "$@"; exit $?; }; done
        sh -c "$last"; exit $?; fi ;;
    info) ;;
    stop) shift; for c; do halt "$c"; done ;;
    compose)
      shift; f=compose.yml p= verb= names= nodeps= tab=$(printf '\\t')
      while [ $# -gt 0 ]; do
        case "$1" in
          -f) f=$2; shift ;;
          -p) p=$2; shift ;;
          --profile) shift ;;
          --no-deps) nodeps=1 ;;
          --no-start) verb=build ;;
          -*) ;;
          *) if [ -z "$verb" ]; then verb=$1; else names="$names $1"; fi ;;
        esac
        [ $# = 0 ] || shift
      done
      if [ "$verb" = up ] && [ -f "$f" ]; then
        awk -v names="$names" -v nodeps="$nodeps" '${COMPOSE_UP_AWK}' "$f" |
          while IFS=$tab read -r c svc role slot feature mem cpus; do
            grep -Fxq -- "$c" "$dir/running" && continue
            del "$c" created
            printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$c" "$svc" "$role" "$slot" "$feature" >> "$dir/created"
            # A setup one-shot has run and exited.
            [ "$role" = setup ] && continue
            printf '%s\\n' "$c" >> "$dir/running"
            printf '%s\\t%s\\t%s\\t%s\\t%s\\t0\\t%s\\n' "$feature" "$(cd "$(dirname "$f")" && pwd)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$mem" "$cpus" "$svc" >> "$dir/containers"
          done
      elif [ "$verb" = down ]; then
        # The project's own: what \`up\` made for this feature, and what a fixture seeded by name alone.
        for c in $(awk -F'\\t' -v p="\${p#*-}" 'NF == 5 { if ($5 == p) print $1; made[$1]; next } !($1 in made) && index($1, p "-") == 1 { print $1 }' "$dir/created" "$dir/running"); do halt "$c"; del "$c" created; done
      fi
      exit 0 ;;
    network) ;;
    *) fail "fake docker: unhandled: $*" ;;
  esac
fi
`;

/** Newline-terminated lines, or nothing for an empty list. */
const lines = (xs: string[]) => xs.map((x) => `${x}\n`).join("");

/** Write the fakes and *world* into *dir* (created if missing); returns where they are. */
export function writeFakes(dir: string, world: FakeWorld = {}): Fakes {
  fs.mkdirSync(dir, { recursive: true });
  const put = (name: string, body: string) => fs.writeFileSync(path.join(dir, name), body);
  put("auth", String(world.auth ?? 0));
  put("repoView", String(world.repoView ?? 0));
  put("labels", lines(world.labels ?? []));
  put("issues.json", JSON.stringify(world.issues ?? []));
  put("items.json", JSON.stringify({ items: world.items ?? [] }));
  put("rules.json", JSON.stringify(world.rules ?? []));
  put("running", lines(world.running ?? []));
  put("containers", lines(world.containers ?? []));
  put("created", "");
  if (world.issue != null) put("issue.json", JSON.stringify(world.issue));
  if (world.prUrl !== undefined) put("prUrl", world.prUrl);
  if (world.prCreate !== undefined) put("prCreate", String(world.prCreate));
  if (world.prState !== undefined) put("prState", world.prState);
  if (world.queuePosition !== undefined) put("queuePosition", String(world.queuePosition));
  if (world.timeline) put("timeline.json", JSON.stringify(world.timeline));
  if (world.versionPr) {
    const { url, queuedAt } = world.versionPr;
    const timelineItems = { nodes: [{ createdAt: queuedAt }] };
    const headRefName = "changeset-release/main";
    put(
      "versionPr.json",
      JSON.stringify([{ url, headRefName, mergedAt: queuedAt, timelineItems }]),
    );
  }
  if (world.mergeSha !== undefined) put("mergeSha", world.mergeSha);
  if (world.mergeable !== undefined) put("mergeable", world.mergeable);
  if (world.headRefOid !== undefined) put("headRefOid", world.headRefOid);
  if (world.prFiles) put("prFiles.json", JSON.stringify(world.prFiles.map((p) => ({ path: p }))));
  if (world.headOrigin) {
    put("headGitDir", world.headOrigin.gitDir);
    put("headBranch", world.headOrigin.branch);
  }
  if (world.execCwd) put("execCwd", world.execCwd);
  for (const tool of ["gh", "docker"])
    fs.writeFileSync(path.join(dir, tool), `#!/bin/sh\ntool=${tool} dir='${dir}'\n${FAKE_SH}`, {
      mode: 0o755,
    });
  return {
    gh: path.join(dir, "gh"),
    docker: path.join(dir, "docker"),
    ghLog: path.join(dir, "calls"),
    dockerLog: path.join(dir, "docker-calls"),
  };
}

/** A state file's rows, split into their columns. */
const rowsOf = (dir: string, name: string) =>
  fs
    .readFileSync(path.join(dir, name), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((r) => r.split("\t"));

/** The container a `containers` row prices; a row with no service names none, only its feature. */
const nameOf = (row: string[]) => `${row[0]}-${row[6] ?? ""}`;

/** Take the containers *names* out of `running` and `containers`, as the fake docker's `stop` does. */
function halt(dir: string, names: string[]): void {
  const drop = (file: string, name: (row: string[]) => string) => {
    const rows = rowsOf(dir, file).filter((r) => !names.includes(name(r)));
    fs.writeFileSync(path.join(dir, file), lines(rows.map((r) => r.join("\t"))));
  };
  drop("containers", nameOf);
  drop("running", (r) => r[0] as string);
}

/** Drops *feature* from what the fake docker logging to *dockerLog* shows as running, from its next call on (SW-859). */
export function stopContainers(dockerLog: string, feature: string): void {
  const dir = path.dirname(dockerLog);
  const own = rowsOf(dir, "containers").filter(([f]) => f === feature);
  halt(dir, own.map(nameOf));
}

export interface FakeDaemon {
  /** Point WERKMEISTER_HOST here. */
  url: string;
  /** Each request, `METHOD /path body`, in order. */
  calls: string[];
  close(): Promise<void>;
}

/**
 * A stand-in for the daemon's HTTP API, as the CLI's daemon client speaks it (SW-426, SW-263):
 * `GET /api/status`, and `POST /api/tool` answered from *tools* (name → structuredContent, or a
 * function of the call's arguments that returns it; one that throws answers 500).
 * Any other tool fails with code FAKE_DAEMON, so a path the fake doesn't cover fails loudly.
 */
export async function startFakeDaemon(tools: Record<string, unknown> = {}): Promise<FakeDaemon> {
  const calls: string[] = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push(`${req.method} ${req.url}${body ? ` ${body}` : ""}`);
    const reply = (status: number, json: unknown) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    if (req.url === "/api/status") return reply(200, { pid: process.pid, loaded: "fake" });
    if (req.method === "POST" && req.url === "/api/tool") {
      const { name, arguments: args } = JSON.parse(body || "{}") as {
        name?: string;
        arguments?: Record<string, unknown>;
      };
      if (name && name in tools) {
        const tool = tools[name];
        try {
          const value = typeof tool === "function" ? await tool(args ?? {}) : tool;
          return reply(200, { structuredContent: value, text: "" });
        } catch (e) {
          return reply(500, {
            error: e instanceof Error ? e.message : String(e),
            code: "FAKE_DAEMON",
          });
        }
      }
      return reply(501, { error: `fake daemon: unhandled tool ${name}`, code: "FAKE_DAEMON" });
    }
    reply(404, { error: `fake daemon: unhandled ${req.method} ${req.url}`, code: "FAKE_DAEMON" });
  });
  return listening(server, calls);
}

const JIRA_STATUSES = ["To Do", "In Progress", "In Review", "Done"];

/**
 * A stand-in for the Jira REST paths jira-rest.ts calls (SW-896): every issue starts `To Do`,
 * `POST …/transitions` moves it, `POST …/comment` is taken. Any other path fails 501, so a path
 * the fake doesn't cover fails loudly. Point JIRA_BASE_URL at `url` with any email and token.
 * Every key is a parentless `fixture issue`, except story SW-595 under epic SW-585 (SW-633).
 * Story SW-596's parent SW-586 answers 500 (SW-1015). SW-964 has two attachments, served from
 * `GET /rest/api/2/attachment/content/<id>`. *statuses* is the workflow: the transitions every issue
 * offers and `GET /rest/api/2/project/<KEY>/statuses` (SW-926). `board` is board 7's issues, which
 * `issue create` files on and ranks (SW-1588, fixture_fake_board.ts).
 */
export async function startFakeJira(
  statuses: string[] = JIRA_STATUSES,
): Promise<FakeDaemon & { board: FakeCard[] }> {
  const calls: string[] = [];
  const { board: cards, handle, search } = fakeBoard();
  const status = new Map<string, string>();
  const statusOf = (key: string) => status.get(key) ?? "To Do";
  // SW-633: SW-595 is a story under epic SW-585, whose description holds the review link.
  const FIXED: Record<string, Record<string, unknown>> = {
    // SW-1060: a grouped member whose description lists its own acceptance criteria.
    "SW-597": {
      summary: "Docs: a grouped member",
      description:
        "Members' work.\n\nh3. Acceptance criteria\n* Member criterion one.\n* Member criterion two.",
    },
    "SW-585": {
      summary: "Werkmeister docs overhaul",
      issuetype: { name: "Epic" },
      description:
        "Findings are cited as Page #N from the review doc.\n\nSpec: [review doc|https://example.invalid/review]",
    },
    "SW-595": {
      summary: "Docs: Troubleshooting leads with the skills",
      issuetype: { name: "Story" },
      parent: { key: "SW-585", fields: { summary: "Werkmeister docs overhaul" } },
    },
    // SW-964: two attachments; the second's name climbs out and its content URL is off-site.
    "SW-964": {
      summary: "Docs: an issue with a mockup",
      attachment: [
        { id: "10", filename: "mock.png", size: 3, mimeType: "image/png" },
        {
          id: "11",
          filename: "../../escape.txt",
          size: 4,
          mimeType: "text/plain",
          content: "https://evil.example.invalid/steal",
        },
      ],
    },
    // SW-1015: its parent can't be read.
    "SW-596": {
      summary: "Docs: a story whose epic is gone",
      issuetype: { name: "Story" },
      parent: { key: "SW-586", fields: { summary: "Deleted epic" } },
    },
  };
  // SW-1304: who holds each issue; `PUT …/assignee` sets it. SW-598 starts with someone else.
  const ME = { accountId: "acct-me", displayName: "Fixture Me" };
  const assignee = new Map<string, { accountId: string; displayName: string }>([
    ["SW-598", { accountId: "acct-other", displayName: "Someone Else" }],
  ]);
  const issue = (key: string) => ({
    key,
    fields: {
      summary: "fixture issue",
      assignee: assignee.get(key) ?? null,
      status: { name: statusOf(key) },
      issuetype: { name: "Task" },
      comment: { comments: [] },
      ...FIXED[key],
    },
  });
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url ?? "/", "http://fake");
    const jql = url.pathname === "/rest/api/2/search/jql" ? url.searchParams.get("jql") : null;
    const searched = jql ? search(jql) : undefined;
    calls.push(
      `${req.method} ${url.pathname}${searched ? ` ${jql}` : ""}${body ? ` ${body}` : ""}`,
    );
    const reply = (code: number, json?: unknown) =>
      res
        .writeHead(code, { "content-type": "application/json" })
        .end(json === undefined ? "" : JSON.stringify(json));
    const onBoard = handle(req.method ?? "", url.pathname, body);
    if (onBoard) return reply(...onBoard);
    if (searched) return reply(...searched);
    if (req.method === "GET" && url.pathname === "/rest/api/3/myself")
      return reply(200, { ...ME, emailAddress: "me@fixture.invalid" });
    const put = /^\/rest\/api\/3\/issue\/([A-Z][A-Z0-9]*-\d+)\/assignee$/.exec(url.pathname)?.[1];
    if (put && req.method === "PUT") {
      if (JSON.parse(body || "{}").accountId !== ME.accountId)
        return reply(400, { errorMessages: ["fake jira: only the signed-in account"] });
      assignee.set(put, ME);
      return reply(204);
    }
    const m = /^\/rest\/api\/2\/issue\/([A-Z][A-Z0-9]*-\d+)(\/transitions|\/comment)?$/.exec(
      url.pathname,
    );
    const key = m?.[1] ?? "";
    if (m && req.method === "GET" && !m[2] && key === "SW-586")
      return reply(500, { errorMessages: ["fake jira: SW-586 can't be read"] });
    if (m && req.method === "GET" && !m[2]) return reply(200, issue(key));
    if (m?.[2] === "/transitions" && req.method === "GET")
      return reply(200, {
        transitions: statuses.map((name, i) => ({ id: String(i + 1), name, to: { name } })),
      });
    if (m?.[2] === "/transitions" && req.method === "POST") {
      const id = Number(JSON.parse(body || "{}").transition?.id);
      const to = statuses[id - 1];
      if (!to) return reply(400, { errorMessages: [`fake jira: no transition ${id}`] });
      status.set(key, to);
      const card = cards.find((c) => c.key === key);
      if (card) card.status = to;
      return reply(204);
    }
    if (m?.[2] === "/comment" && req.method === "POST") return reply(201, {});
    const att = /^\/rest\/api\/2\/attachment\/content\/(\d+)$/.exec(url.pathname)?.[1];
    if (att && req.method === "GET") return res.writeHead(200).end(`bytes of ${att}`);
    if (req.method === "GET" && url.pathname === "/rest/api/2/search/jql") {
      const keys = /key in \(([^)]*)\)/.exec(url.searchParams.get("jql") ?? "")?.[1] ?? "";
      const found = keys
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean);
      return reply(200, { issues: found.map(issue) });
    }
    if (
      req.method === "GET" &&
      /^\/rest\/api\/2\/project\/[A-Z][A-Z0-9]*\/statuses$/.test(url.pathname)
    )
      return reply(200, [{ name: "Task", statuses: statuses.map((name) => ({ name })) }]);
    // SW-924: `project add` lists the boards, then the picked one's columns.
    if (req.method === "GET" && url.pathname === "/rest/agile/1.0/board")
      return reply(200, {
        isLast: true,
        values: [
          { id: 7, name: "SW board", type: "kanban" },
          { id: 9, name: "SW sprints", type: "scrum" },
        ],
      });
    const board = /^\/rest\/agile\/1\.0\/board\/(\d+)\/configuration$/.exec(url.pathname)?.[1];
    if (board && req.method === "GET")
      return ["7", "9"].includes(board)
        ? reply(200, {
            columnConfig: {
              columns: ["Backlog", "Ready", "In Progress", "Done"].map((name) => ({ name })),
            },
          })
        : reply(404, { errorMessages: [`fake jira: no board ${board}`] });
    reply(501, { errorMessages: [`fake jira: unhandled ${req.method} ${url.pathname}`] });
  });
  return { ...(await listening(server, calls)), board: cards };
}

/**
 * A stand-in for the Docker Engine API on a unix socket (SW-1290), over the state files of the fake docker in *dir*
 * (SW-1652), read at each request: `GET …/containers/json` lists *feature*'s containers matching every label filter,
 * a stopped one with `all` only, and `POST …/containers/<name>/pause|unpause|stop` changes one. Anything else answers
 * 404, so a path the fake doesn't cover fails loudly. *slot* labels a container no `compose up` made. Point
 * DOCKER_HOST at `url`.
 */
export async function startFakeEngine(
  socket: string,
  feature: string,
  dir: string,
  slot = "1",
): Promise<FakeDaemon> {
  const paused = new Set<string>();
  const containers = () => {
    const running = new Set(rowsOf(dir, "running").map(([name]) => name as string));
    const rows = rowsOf(dir, "created").filter((r) => r[4] === feature);
    for (const name of running)
      if (name.startsWith(`${feature}-`) && !rows.some((r) => r[0] === name))
        rows.push([name, name.slice(feature.length + 1), "app", slot]);
    return rows.map(([name = "", service = "", role = "", at = slot]) => ({
      name,
      state: !running.has(name) ? "exited" : paused.has(name) ? "paused" : "running",
      labels: {
        "com.docker.compose.project": projectName(feature),
        "com.docker.compose.service": service,
        "com.docker.compose.oneoff": "False",
        [`${LABEL_PREFIX}.feature`]: feature,
        [`${LABEL_PREFIX}.role`]: role,
        [`${LABEL_PREFIX}.slot`]: at,
      } as Record<string, string>,
    }));
  };
  const calls: string[] = [];
  const server = http.createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`);
    const url = new URL(req.url ?? "/", "http://engine");
    const reply = (status: number, json?: unknown) =>
      json === undefined
        ? res.writeHead(status).end()
        : res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    if (req.method === "GET" && url.pathname.endsWith("/containers/json")) {
      const want: string[] = JSON.parse(url.searchParams.get("filters") ?? "{}").label ?? [];
      const matches = (labels: Record<string, string>) =>
        want.every((f) => {
          const [k = "", v] = f.split("=", 2);
          return k in labels && (v === undefined || labels[k] === v);
        });
      const all = /^(1|true)$/.test(url.searchParams.get("all") ?? "");
      return reply(
        200,
        containers()
          .filter((c) => (all || c.state !== "exited") && matches(c.labels))
          .map((c) => ({
            Id: c.name,
            Names: [`/${c.name}`],
            State: c.state,
            Status: c.state === "exited" ? "Exited (0) 1 minute ago" : "Up 1 minute",
            Labels: c.labels,
            Ports: [],
          })),
      );
    }
    const [, name = "", act] =
      /\/containers\/([^/]+)\/(pause|unpause|stop)$/.exec(url.pathname) ?? [];
    if (req.method === "POST" && containers().some((c) => c.name === name)) {
      paused.delete(name);
      if (act === "pause") paused.add(name);
      if (act === "stop") halt(dir, [name]);
      return reply(204);
    }
    reply(404, { message: `fake engine: unhandled ${req.method} ${req.url}` });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, resolve);
  });
  return { url: `unix://${socket}`, calls, close: () => closeServer(server) };
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

async function listening(server: http.Server, calls: string[]): Promise<FakeDaemon> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, calls, close: () => closeServer(server) };
}
