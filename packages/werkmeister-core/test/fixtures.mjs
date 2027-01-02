/**
 * A temp `~/.werkmeister` for tests that reach the machine-global config.
 *
 * CI runs on a clean machine: no `~/.werkmeister/{config,services,ports}.yaml`, and
 * `loadServices`/`loadPorts` throw "Required config file not found" rather than
 * returning empty. A test that borrows the developer's real registry passes
 * locally and fails there — which is exactly how nine of these got merged.
 *
 * `WERKMEISTER_CONFIG_FILE` relocates the whole set (see `configPath` in config.ts),
 * so pointing it at a seeded temp dir makes a test hermetic in one move.
 * Before merging a core test, run it unconfigured:
 *   EMPTY=$(mktemp -d) WERKMEISTER_CONFIG_FILE="$EMPTY/.werkmeister/config.yaml" node --test *.test.mjs
 *
 * Not named `*.test.mjs` on purpose: the suite globs that pattern.
 */
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, before } from "node:test";

// The shell's would list the person's real workspaces. Dropped on load, not in withSandboxHome: tests set
// their own before calling it (SW-1677).
delete process.env.WERKMEISTER_WORKSPACES_ROOT;

/** Path overrides core takes before the werkmeister home; env.sh exports a person's real ones (SW-1677). */
const PATH_OVERRIDES = [
  "WERKMEISTER_CACHE_FILE",
  "WERKMEISTER_CERTS_DIR",
  "WERKMEISTER_MODEL_PRICING_YAML",
  "WERKMEISTER_PORTS_YAML",
  "WERKMEISTER_REPOS_ROOT",
  "WERKMEISTER_SERVICES_YAML",
  "WERKMEISTER_WORKSPACE_CONFIG",
];

/** Two services with the coordinates the endpoint and detect paths read. */
const SERVICES = `services:
  backend:
    type: api
    repo: demo-repo
    port_offset: 2
    k8s_forward_port: 9052
    k8s_namespace: dev
    k8s_deployment: backend
  frontend:
    type: web
    repo: demo-repo
    port_offset: 3
`;

const PORTS = `feature_slots:
  count: 12
  base_port: 11100
  ports_per_slot: 20
`;

/**
 * A `deps.run` on *env*. Like `execRun` it holds the child's stdin open while it runs: `spawnSync` ends it at once,
 * which a regenerate's container takes for a killed caller (SW-1784).
 */
export const execOn = (env) => (cmd, args, cwd) =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd, env, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({
        code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
        stdout,
        stderr,
      }),
    );
  });

/** Claude Code's matching: `:*` is a word-boundary prefix, any other rule exact (SW-560's probe). */
export const claudeAllows = (rules, cmd) =>
  rules.some((r) => {
    const m = /^Bash\((.*?)(:\*)?\)$/.exec(r);
    return m && (m[2] ? cmd === m[1] || cmd.startsWith(`${m[1]} `) : cmd === m[1]);
  });

/**
 * Pin `WERKMEISTER_ROOT` to this checkout's `apps/cli` for the calling test file.
 *
 * Developer shells export it at the main checkout, and `sandboxRoot()` honours it
 * first, so a direct `node --test x.test.mjs` would otherwise build, spawn or
 * write there (SW-137, SW-168). `turbo` filters it out, which hides the problem.
 * Call once at the top level of any test that reaches `sandboxRoot()` and does
 * not set its own root. It also sets `WERKMEISTER_ROOT_PINNED`, which disarms the
 * SW-239 guard in `sandboxRoot()`: a test that never pins fails there.
 */
export function pinWerkmeisterRoot() {
  let prev;
  let prevPinned;
  before(() => {
    prev = process.env.WERKMEISTER_ROOT;
    prevPinned = process.env.WERKMEISTER_ROOT_PINNED;
    process.env.WERKMEISTER_ROOT = path.resolve(
      import.meta.dirname,
      "..",
      "..",
      "..",
      "apps",
      "cli",
    );
    process.env.WERKMEISTER_ROOT_PINNED = "1";
  });
  after(() => {
    if (prev === undefined) delete process.env.WERKMEISTER_ROOT;
    else process.env.WERKMEISTER_ROOT = prev;
    if (prevPinned === undefined) delete process.env.WERKMEISTER_ROOT_PINNED;
    else process.env.WERKMEISTER_ROOT_PINNED = prevPinned;
  });
}

/**
 * Let the calling test file reach a Docker engine: the real one, or the fake
 * its own `DOCKER_HOST` points at.
 *
 * Without it, `resolveEndpoint()` hands a test a dead socket (SW-259), so a test
 * can't read host containers by accident — another workspace's containers on a
 * test's slot failed SW-245's gate. Call once at the top level, like
 * `pinWerkmeisterRoot()`.
 */
export function useDockerEngine() {
  let prev;
  before(() => {
    prev = process.env.WERKMEISTER_DOCKER_ENGINE;
    process.env.WERKMEISTER_DOCKER_ENGINE = "1";
  });
  after(() => {
    if (prev === undefined) delete process.env.WERKMEISTER_DOCKER_ENGINE;
    else process.env.WERKMEISTER_DOCKER_ENGINE = prev;
  });
}

/**
 * Run *verb* with feature `feat` of workspace *ws* up on a fake Engine and docker; returns the containers it
 * stopped. Call it once per test file, before anything else there reaches Docker: core keeps its first client.
 */
export async function onFakeDocker(ws, verb) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-docker-"));
  const stopped = [];
  const api = {
    Id: "feat-api-id",
    Names: ["/feat-api"],
    State: "running",
    Status: "Up 1 hour",
    Ports: [],
    Labels: {
      "com.docker.compose.project": "werkmeister-feat",
      "com.docker.compose.service": "api",
      "com.werkmeister.feature": "feat",
      "com.werkmeister.slot": "1",
    },
  };
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://engine");
    res.setHeader("content-type", "application/json");
    const name = /\/containers\/([^/]+)\/stop$/.exec(pathname)?.[1];
    if (name) stopped.push(name);
    res.statusCode = name ? 204 : pathname.endsWith("/containers/json") ? 200 : 404;
    res.end(name ? undefined : JSON.stringify(res.statusCode === 200 ? [api] : { message: "no" }));
  });
  await new Promise((r) => server.listen(path.join(dir, "docker.sock"), r));
  const fake = path.join(dir, "docker");
  // workspaceForFeature reads the container's working_dir label through `docker ps`.
  fs.writeFileSync(fake, `#!/bin/sh\necho '${ws}'\n`, { mode: 0o755 });
  const env = {
    DOCKER_HOST: `unix://${path.join(dir, "docker.sock")}`,
    WERKMEISTER_DOCKER_BIN: fake,
    // Here, not useDockerEngine(): the file's other tests keep the dead socket (SW-259).
    WERKMEISTER_DOCKER_ENGINE: "1",
    // stop() hands the queue to the daemon when it has a token: never the caller's real one.
    WERKMEISTER_MCP_TOKEN: "",
    WERKMEISTER_HOST: "http://127.0.0.1:65535",
  };
  const prev = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    await verb();
    return stopped;
  } finally {
    for (const [k, v] of Object.entries(prev))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Resolve once a spawned server prints its "listening" line on stderr; reject with that stderr if it
 * exits first. A count of polls failed a loaded gate (SW-1434): a cold start took past 20 s there.
 */
export function waitForListening(child, backstopMs = 300_000) {
  return new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(
      () => reject(new Error(`server never listened in ${backstopMs} ms:\n${stderr}`)),
      backstopMs,
    );
    const done = (fn) => {
      clearTimeout(timer);
      child.stderr.off("data", onData);
      child.off("exit", onExit);
      fn();
    };
    const onData = (d) => {
      stderr += d;
      if (stderr.includes("listening")) done(resolve);
    };
    const onExit = (code, signal) =>
      done(() =>
        reject(new Error(`server exited (code ${code ?? signal}) before listening:\n${stderr}`)),
      );
    child.stderr.on("data", onData);
    child.on("exit", onExit);
  });
}

// SW-387: a socket per request. The daemon drops idle sockets at 6 s; a starved client still sends on them (ECONNRESET).
export function fetchFresh(url, init = {}) {
  const headers = new Headers(init.headers);
  headers.set("connection", "close");
  return fetch(url, { ...init, headers });
}

/**
 * Run *fn* against a seeded temp werkmeister home.
 *
 * `overrides` merges extra top-level YAML into config.yaml (e.g. a
 * `standards_dir`). `services`/`ports` replace the defaults above when a test
 * needs a different registry. Restores the previous env and removes the dir.
 * A test that wants one of `PATH_OVERRIDES` sets it inside *fn*: the caller's are unset.
 */
export async function withSandboxHome(
  fn,
  { services = SERVICES, ports = PORTS, config = "" } = {},
) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-home-"));
  const cfg = path.join(home, "config.yaml");
  fs.writeFileSync(cfg, `version: 1\n${config}`);
  fs.writeFileSync(path.join(home, "services.yaml"), services);
  fs.writeFileSync(path.join(home, "ports.yaml"), ports);

  // os.homedir() reads HOME: without this, tokens and locks land in the real ~ outside with-temp-home (SW-433).
  const env = {
    WERKMEISTER_CONFIG_FILE: cfg,
    // Docker's context lives in the real ~/.docker; pinned before HOME moves, as with-temp-home does (SW-285).
    DOCKER_CONFIG: process.env.DOCKER_CONFIG || path.join(os.homedir(), ".docker"),
    HOME: path.join(home, "home"),
  };
  fs.mkdirSync(env.HOME);
  const prev = Object.fromEntries(
    [...Object.keys(env), ...PATH_OVERRIDES].map((k) => [k, process.env[k]]),
  );
  for (const k of PATH_OVERRIDES) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return await fn(home);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
}

/** Make *dir*, a plain repo with a commit, a worktree of *source*, a folder this makes, on *branch* at the same commit. */
function asWorktree(dir, source, branch) {
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  fs.mkdirSync(source, { recursive: true });
  fs.renameSync(path.join(dir, ".git"), path.join(source, ".git"));
  git(source, "checkout", "-q", "--detach");
  git(source, "branch", "-f", branch);
  // `worktree add` takes no folder with files in it: add an empty one, then move its `.git` here.
  const empty = path.join(`${source}-worktree`, path.basename(dir));
  git(source, "worktree", "add", "-q", "--no-checkout", empty, branch);
  fs.renameSync(path.join(empty, ".git"), path.join(dir, ".git"));
  fs.rmSync(path.dirname(empty), { recursive: true });
  git(source, "worktree", "repair", dir);
  git(dir, "reset", "-q");
}

/**
 * Make *ws*, a plain repo with a commit, what `workspace new` makes: a worktree of `<repos>/record` on the
 * workspace's own branch. Record commits run in no other (SW-1731).
 */
export const asRecordWorktree = (ws, repos) =>
  asWorktree(ws, path.join(repos, "record"), `${os.userInfo().username}/${path.basename(ws)}`);

/** Make *dir*, a plain repo with a commit, a code worktree of `<repos>/<its name>` on *branch*. Close-out takes no other (SW-1754). */
export const asCodeWorktree = (dir, repos, branch = "me/ws") =>
  asWorktree(dir, path.join(repos, path.basename(dir)), branch);

/** Run *fn* with *ws* made a record worktree, on a machine whose workspaces root is the folder it is in. */
export async function withRecordWorktree(ws, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "record-repos-"));
  const repos = path.join(tmp, "repos");
  try {
    asRecordWorktree(ws, repos);
    return await withSandboxHome(fn, {
      config: `paths:\n  workspaces_root: ${path.dirname(ws)}\n  repos_root: ${repos}\n`,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * True when a real Docker daemon answers.
 *
 * Tests that need live containers use this to skip rather than fail: CI has no
 * werkmeister stack, and "no containers" is indistinguishable from "no daemon" in
 * most of these code paths.
 */
export async function dockerAvailable() {
  try {
    const { docker } = await import("../dist/docker.js");
    await docker().listContainers({ limit: 1 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Run *fn* with $WERKMEISTER_GH_BIN pointing at a fake `gh`: `issue view` prints
 * `issue` as JSON (exit 1 when null), `auth status` exits `auth`, `repo view` exits `repoView`.
 * Like the real repo, `issue edit --add-label` fails for a label not in `labels`;
 * `label create` adds one. `project item-list` prints `{ items }`, `issue list` prints
 * `issues` (for every repo). `api user` prints `octo`, `search prs` prints `[]`.
 * Every call is a line in `<dir>/calls`; any other subcommand exits 1, so a code path
 * the fake doesn't cover fails the test instead of passing on empty output (SW-148).
 */
export async function withFakeGh(
  { issue = null, auth = 0, repoView = 0, labels = [], items = [], issues = [] } = {},
  fn,
) {
  // The same fake as the fixture's (SW-427).
  const { writeFakes } = await import("../dist/fixture_fakes.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-gh-"));
  const { gh: bin } = writeFakes(dir, { issue, auth, repoView, labels, items, issues });
  const prev = process.env.WERKMEISTER_GH_BIN;
  process.env.WERKMEISTER_GH_BIN = bin;
  try {
    return await fn(bin);
  } finally {
    if (prev === undefined) delete process.env.WERKMEISTER_GH_BIN;
    else process.env.WERKMEISTER_GH_BIN = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** `hooks` plus the agent-state entry every workspace gets on each of its events (SW-46). */
export async function withAgentState(hooks) {
  const { AGENT_STATE_EVENTS, buildAgentStateEntry } = await import(
    "../dist/harness/claude/hooks_gen.js"
  );
  const out = { ...hooks };
  for (const event of AGENT_STATE_EVENTS)
    out[event] = [...(out[event] ?? []), buildAgentStateEntry()];
  return out;
}

/**
 * Run *fn* inside the seeded fixture `with-fixture-workspace` uses (SW-292): its registry, a
 * workspace whose code repo has a local bare origin, and logging fake gh and docker in the env.
 * `opts` is `seedFixture`'s (e.g. `slotsFull` leases every slot to other features, `containers` and `queue` seed what the scheduler reads), plus the `gate` / `bare` presets (fixturePreset). Restores the env and removes the dir.
 */
export async function withFixtureWorkspace(fn, opts = {}) {
  const { fixturePreset, seedFixture } = await import("../dist/fixture_workspace.js");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-fixture-")));
  // jira: true starts a fake Jira (SW-896); its calls are fx.jiraCalls.
  const { startFakeJira } = await import("../dist/fixture_fakes.js");
  const jira = opts.jira ? await startFakeJira() : null;
  let prev = {};
  try {
    // Inside the try: a refused preset closes the fake Jira instead of hanging the file (SW-915).
    const fx = seedFixture(root, {
      ...fixturePreset({ ...opts, jira: undefined }),
      jira: jira?.url,
    });
    fx.jiraCalls = jira?.calls;
    prev = Object.fromEntries(Object.keys(fx.env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, fx.env);
    return await fn(fx);
  } finally {
    await jira?.close();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/**
 * Queue *feature* as `workspace init` and `up()` leave it (SW-1032): its
 * `.env` (`FEATURE=`), `.werkmeister/workspace.yml`, a compose.yml (1 CPU and 1 GiB per service, as the
 * `--queue` seed has it), a lease at the next free slot, its `queue.json` entry last and its
 * waiting.json, under *root* (default `workspacesRoot()`, set by withFixtureWorkspace; pass one under
 * withSandboxHome). Returns the workspace folder.
 */
export async function queueWorkspace(
  feature,
  { waitedMin = 0, services, autonomous = false, root } = {},
) {
  const { workspacesRoot } = await import("../dist/config.js");
  const { queuePath, readLeases, readQueue, writeLeases } = await import(
    "../dist/scheduler_state.js"
  );
  const { writeWaiting } = await import("../dist/agent_state.js");
  const ws = path.join(root ?? workspacesRoot(), feature);
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".env"), `FEATURE=${feature}\n`);
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), `autonomous: ${autonomous}\n`);
  const svc = (name) =>
    `  ${name}:\n    image: fixture\n    deploy:\n      resources:\n        limits:\n          cpus: "1"\n        reservations:\n          memory: 1g\n`;
  fs.writeFileSync(
    path.join(ws, "compose.yml"),
    `services:\n${(services ?? ["app"]).map(svc).join("")}`,
  );
  const leases = readLeases();
  const slot = Math.max(0, ...Object.values(leases).map((l) => l.slot)) + 1;
  writeLeases({ ...leases, [feature]: { slot, workspace: ws } });
  const queue = [...readQueue().filter((f) => f !== feature), feature];
  fs.mkdirSync(path.dirname(queuePath()), { recursive: true });
  fs.writeFileSync(queuePath(), JSON.stringify(queue));
  writeWaiting(ws, {
    position: queue.length,
    reason: "waiting for capacity",
    ...(services && { services }),
    since: new Date(Date.now() - waitedMin * 60_000).toISOString(),
  });
  return ws;
}

/**
 * Run *fn* with a fake daemon (`startFakeDaemon` in fixture_fakes.ts: `/api/status`, and
 * `/api/tool` answered from *tools*) and WERKMEISTER_HOST pointing at it (SW-426, SW-263).
 * Pass `daemon.url` to withFixtureWorkspace's `daemon` to reach it from a fixture.
 */
export async function withFakeDaemon(fn, tools = {}) {
  const { startFakeDaemon } = await import("../dist/fixture_fakes.js");
  const daemon = await startFakeDaemon(tools);
  const prev = process.env.WERKMEISTER_HOST;
  process.env.WERKMEISTER_HOST = daemon.url;
  try {
    return await fn(daemon);
  } finally {
    if (prev === undefined) delete process.env.WERKMEISTER_HOST;
    else process.env.WERKMEISTER_HOST = prev;
    await daemon.close();
  }
}

/**
 * Seed one session's hook record (SW-487 per-session files) as the badge *agent* would read:
 * working = busy, needs-you = an ask, done = stopped. For tests that used to write agent-state.json.
 */
export function writeSessionState(
  dir,
  agent,
  { question, at = new Date().toISOString(), id = "s1" } = {},
) {
  const rec =
    agent === "working"
      ? { status: "busy", at, last: at }
      : agent === "needs-you"
        ? {
            status: "idle",
            at,
            stopped: true,
            ask: { kind: "question", what: question ?? "?", at, source: "session" },
          }
        : agent === "done"
          ? { status: "idle", at, stopped: true }
          : { status: "idle", at };
  const sessions = path.join(dir, ".werkmeister", "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, `${id}.json`), JSON.stringify(rec));
}

/** Write each `{ id: record }` as its own `.werkmeister/sessions/<id>.json`, as the hooks do (SW-487). */
export function writeSessions(dir, sessions) {
  const d = path.join(dir, ".werkmeister", "sessions");
  fs.mkdirSync(d, { recursive: true });
  for (const [id, rec] of Object.entries(sessions))
    fs.writeFileSync(path.join(d, `${id}.json`), JSON.stringify(rec));
}

/**
 * Registry repos as clones under *root* (a `paths.repos_root`), each with a GitHub `origin`
 * naming its owner: `{ web: "acme/web" }`. werkmeister reads repo owners from there. Returns *root*.
 */
export function cloneOrigins(root, slugs) {
  for (const [name, slug] of Object.entries(slugs)) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("git", ["-C", dir, "remote", "add", "origin", `git@github.com:${slug}.git`]);
  }
  return root;
}
