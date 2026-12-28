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
import { containerOf } from "./config.js";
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
  /** `gh pr view`'s `files`, as paths (default none) (SW-959). */
  prFiles?: string[];
  /** `gh pr view`'s `headRefOid` (default `""`). */
  headRefOid?: string;
  /** Set: `headRefOid` is this bare repo's branch head at each view, so it follows `pr open`'s and `pr push`'s pushes (SW-922). */
  headOrigin?: { gitDir: string; branch: string };
  /** `gh api repos/…/rules/branches/…` prints these (the base's active rules); default none. */
  rules?: unknown[];
  /** Containers the fake docker shows as running, to the gate's `ps --format {{.Names}}…` only. */
  running?: string[];
  /** `docker inspect` lines (`feature\tworkdir\tstartedAt\tmemory\tnanoCpus\texecs`) the scheduler reads as running features (SW-685). */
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

// Unknown verbs exit 1, so a code path a fake doesn't cover fails loudly (SW-148).
// `pr list` prints nothing: pr open's --jq leaves no URL when no PR is open.
// Only the gate's `ps --format {{.Names}}\t{{.State}}` sees running containers; every other `ps`
// (-q/-aq by label) finds none, so no teardown of a pre-rename project runs on a fake hit. Only the
// scheduler's exact feature-label `ps -q` and its NanoCPUs `inspect` see `containers` (SW-685).
// POSIX sh, not node: a fixture flow makes dozens of gh/docker calls and a node start was ~100 ms
// each. The world is plain files next to the script (writeFakes), so there is no JSON to parse.
const FAKE_SH = `get() { v=$2; [ -f "$dir/$1" ] && IFS= read -r v < "$dir/$1"; printf '%s' "$v"; }
show() { IFS= read -r v < "$dir/$1"; printf '%s\\n' "$v"; }
out() { printf '%s\\n' "$1"; }
fail() { printf '%s\\n' "$1" >&2; exit 1; }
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
      # The merge queue (SW-1507): the first PR asked about is at \`queuePosition\`, or in no queue.
      case "$*" in *mergeQueueEntry*) ;; *) fail "fake gh: unhandled: $*" ;; esac
      place=$(get queuePosition "")
      out "{\\"data\\":{\\"p0\\":{\\"mergeQueueEntry\\":$([ -n "$place" ] && printf '{"position":%s}' "$place" || printf null)}}}" ;;
    "api "*)
      # The gate's merge row (SW-457), pr watch's inline comments (SW-1510): any other \`gh api\` path still falls through to unhandled.
      case "$2" in */rules/branches/*) show rules.json ;; repos/*/pulls/*/comments) out '[]' ;; *) fail "fake gh: unhandled: $*" ;; esac ;;
    "search prs"|"run list") out '[]' ;;
    "pr list") ;;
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
    stop|compose|network) ;;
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
  if (world.issue != null) put("issue.json", JSON.stringify(world.issue));
  if (world.prUrl !== undefined) put("prUrl", world.prUrl);
  if (world.prCreate !== undefined) put("prCreate", String(world.prCreate));
  if (world.prState !== undefined) put("prState", world.prState);
  if (world.queuePosition !== undefined) put("queuePosition", String(world.queuePosition));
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

/** Drops *feature* from what the fake docker logging to *dockerLog* shows as running, from its next call on (SW-859). */
export function stopContainers(dockerLog: string, feature: string): void {
  const file = path.join(path.dirname(dockerLog), "containers");
  const rows = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  fs.writeFileSync(file, lines(rows.filter((r) => r.split("\t")[0] !== feature)));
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
  const { board: cards, handle } = fakeBoard();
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
    calls.push(`${req.method} ${url.pathname}${body ? ` ${body}` : ""}`);
    const reply = (code: number, json?: unknown) =>
      res
        .writeHead(code, { "content-type": "application/json" })
        .end(json === undefined ? "" : JSON.stringify(json));
    const onBoard = handle(req.method ?? "", url.pathname, body);
    if (onBoard) return reply(...onBoard);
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
 * A stand-in for the Docker Engine API on a unix socket (SW-1290): *services* of *feature* run on
 * slot 1, `GET …/containers/json` lists those matching every label filter, and
 * `POST …/containers/<name>/pause|unpause` flips one. Anything else answers 404, so a path the
 * fake doesn't cover fails loudly. Point DOCKER_HOST at `url`.
 */
export async function startFakeEngine(
  socket: string,
  feature: string,
  services: string[],
): Promise<FakeDaemon> {
  // The slot and the live containers come from the Engine (dockerode); the fake docker CLI never reaches them.
  const containers = new Map(
    services.map((s) => [
      containerOf(feature, s),
      {
        state: "running",
        labels: {
          "com.docker.compose.project": projectName(feature),
          "com.docker.compose.service": s,
          "com.docker.compose.oneoff": "False",
          [`${LABEL_PREFIX}.feature`]: feature,
          [`${LABEL_PREFIX}.slot`]: "1",
        } as Record<string, string>,
      },
    ]),
  );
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
      return reply(
        200,
        [...containers]
          .filter(([, c]) => matches(c.labels))
          .map(([name, c]) => ({
            Id: name,
            Names: [`/${name}`],
            State: c.state,
            Status: "Up 1 minute",
            Labels: c.labels,
            Ports: [],
          })),
      );
    }
    const act = /\/containers\/([^/]+)\/(pause|unpause)$/.exec(url.pathname);
    const target = act && containers.get(act[1] as string);
    if (req.method === "POST" && target) {
      target.state = act[2] === "pause" ? "paused" : "running";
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
