// SW-70: Pause freezes a workspace's running containers and holds its session;
// Resume brings back exactly those and tells the session to continue. A fake
// Engine on a unix socket stands in for the daemon, a `docker` stub for the CLI
// lookups and a `claude` stub for claude-send: nothing touches a real container.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { useDockerEngine, writeSessionState, writeSessions } from "./fixtures.mjs";

useDockerEngine();

const dir = fs.mkdtempSync(path.join(tmpdir(), "sandbox-pause-"));
const sock = path.join(dir, "docker.sock");
const root = path.join(dir, "features");
const ws = path.join(root, "demo-ws");
const dot = path.join(ws, ".werkmeister");
fs.mkdirSync(dot, { recursive: true });
fs.writeFileSync(path.join(dot, "workspace.yml"), "feature: demo\n");
fs.writeFileSync(path.join(ws, "compose.yml"), "services: {}\n");
fs.writeFileSync(path.join(ws, ".env"), "FEATURE=demo\n");
const home = path.join(dir, "home");
fs.mkdirSync(path.join(home, ".werkmeister"), { recursive: true });
const config = path.join(home, ".werkmeister", "config.yaml");
fs.writeFileSync(config, `version: 1\npaths:\n  workspaces_root: ${root}\n`);
fs.writeFileSync(path.join(home, ".werkmeister", "services.yaml"), "services: {}\n");
fs.writeFileSync(
  path.join(home, ".werkmeister", "ports.yaml"),
  "feature_slots:\n  count: 12\n  base_port: 11100\n  ports_per_slot: 20\n",
);
// The compose-label lookup shells out to `docker ps`; this one names the workspace.
const bin = path.join(dir, "bin");
fs.mkdirSync(bin);
fs.writeFileSync(
  path.join(bin, "docker"),
  `#!/bin/sh\nsleep "\${DOCKER_DELAY:-0}"\necho "${ws}"\n`,
  { mode: 0o755 },
);
const claudeLog = path.join(dir, "claude.log");
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\necho "$@" >> "${claudeLog}"\n`, {
  mode: 0o755,
});

const LABELS = {
  "com.docker.compose.project": "sandbox-demo",
  "com.sandbox.local.feature": "demo",
  "com.sandbox.local.slot": "3",
};
let containers;
const reset = () => {
  containers = {
    "demo-db": { service: "db", state: "running" },
    "demo-api": { service: "api", state: "running", deps: "db:service_started:false" },
    "demo-install": { service: "install", state: "running", role: "setup" },
    "demo-web": { service: "web", state: "exited" },
    "demo-manual": { service: "manual", state: "paused" },
  };
};
let calls = [];
let markerAtCall = [];
let reply = {};
const pausedFile = path.join(dot, "paused.json");

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://engine");
  res.setHeader("content-type", "application/json");
  if (url.pathname.endsWith("/containers/json")) {
    const all = url.searchParams.get("all") === "true";
    const list = Object.entries(containers)
      .filter(([, c]) => all || c.state !== "exited")
      .map(([name, c]) => ({
        Id: `${name}-id`,
        Names: [`/${name}`],
        State: c.state,
        Status: c.state === "exited" ? "Exited (0) 1 hour ago" : "Up 1 hour",
        Ports: [],
        Labels: {
          ...LABELS,
          "com.docker.compose.service": c.service,
          ...(c.deps ? { "com.docker.compose.depends_on": c.deps } : {}),
          ...(c.role ? { "com.sandbox.local.role": c.role } : {}),
        },
      }));
    res.end(JSON.stringify(list));
    return;
  }
  const m = /\/containers\/([^/]+)\/(json|pause|unpause|start)$/.exec(url.pathname);
  const c = m && containers[m[1]];
  if (!c) {
    res.statusCode = 404;
    res.end(JSON.stringify({ message: "No such container" }));
    return;
  }
  const [, name, action] = m;
  if (action === "json") {
    res.end(
      JSON.stringify({
        State: { Running: c.state !== "exited", Paused: c.state === "paused" },
      }),
    );
    return;
  }
  calls.push(`${action} ${name}`);
  markerAtCall.push(fs.existsSync(pausedFile));
  const code = reply[name];
  if (code) {
    res.statusCode = code;
    res.end(JSON.stringify({ message: code === 409 ? "already paused" : "cgroup freeze failed" }));
    return;
  }
  c.state = action === "pause" ? "paused" : "running";
  res.statusCode = 204;
  res.end();
});
// The Engine shares this process's loop: a slow docker stub blocks it past the 5 s
// keep-alive default, and the next test's request would land on a closed socket (SW-299).
server.keepAliveTimeout = 0;
await new Promise((resolve) => server.listen(sock, resolve));
process.env.DOCKER_HOST = `unix://${sock}`;
process.env.HOME = home;
process.env.WERKMEISTER_CONFIG_FILE = config;
process.env.CLAUDE_BIN = path.join(bin, "claude");
process.env.PATH = `${bin}:${process.env.PATH}`;
process.chdir(ws);

const { down, pause, resume, restart, up } = await import("../dist/lifecycle.js");
const { claimResumeNudge, resumeAndNudge, sendToClaudeSession } = await import(
  "../dist/sandbox.js"
);
const { readPaused, writePaused, RESUME_NUDGE } = await import("../dist/agent_state.js");
const { collectingReporter, withReporter } = await import("../dist/reporter.js");
const { startTurn } = await import("../dist/harness/claude/session.js");

const nudgeFile = path.join(dot, "resume-nudge.json");
const readLog = () => (fs.existsSync(claudeLog) ? fs.readFileSync(claudeLog, "utf8") : "");

after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  reset();
  calls = [];
  markerAtCall = [];
  reply = {};
  delete process.env.DOCKER_DELAY;
  delete process.env.WERKMEISTER_TIMEOUT_SCALE;
  for (const f of [
    pausedFile,
    nudgeFile,
    claudeLog,
    path.join(dot, "agent-state.json"),
    path.join(dot, "sessions"),
  ])
    fs.rmSync(f, { force: true, recursive: true });
});

test("pause freezes exactly the running containers, dependents first, after writing the record", async () => {
  writeSessionState(ws, "working");
  const r = await pause("demo");
  assert.deepEqual(r.containers, ["demo-db", "demo-api", "demo-install"]);
  assert.deepEqual(calls, ["pause demo-install", "pause demo-api", "pause demo-db"]);
  assert.ok(markerAtCall.every(Boolean), "the record exists before the first freeze");
  const rec = readPaused(ws);
  assert.deepEqual(rec.containers, ["demo-db", "demo-api", "demo-install"]);
  assert.equal(rec.was_working, true);
  // A workspace that predates SW-46 gets the hook that carries the gate.
  const settings = JSON.parse(fs.readFileSync(path.join(ws, ".claude", "settings.json"), "utf8"));
  assert.match(JSON.stringify(settings.hooks.PreToolUse), /werkmeister internal agent-state/);
});

// SW-681: a turn that ended with a background shell still running is working, so Resume tells it to continue.
test("pause records was_working for a stopped session whose background shell still runs", async () => {
  const at = new Date().toISOString();
  const stopped = { status: "idle", at, last: at, stopped: true };
  fs.mkdirSync(path.join(dot, "sessions"), { recursive: true });
  fs.writeFileSync(path.join(dot, "sessions", "s1.json"), JSON.stringify(stopped));
  await pause("demo");
  assert.equal(readPaused(ws).was_working, false, "a finished turn isn't working");
  fs.rmSync(pausedFile);
  const shell = { command: "werkmeister pr open", at, id: "b1" };
  fs.writeFileSync(path.join(dot, "sessions", "s1.json"), JSON.stringify({ ...stopped, shell }));
  await pause("demo");
  assert.equal(readPaused(ws).was_working, true);
});

test("pause refuses twice and a feature with no slot", async () => {
  await pause("demo");
  await assert.rejects(pause("demo"), { code: "ALREADY_PAUSED" });
  await assert.rejects(pause("nope"), { code: "NOT_RUNNING" });
});

// SW-299: a loaded host can make the label lookup's `docker ps` slow; that must not lose the workspace.
// Timeouts at 0.1 scale: the 300 s cap is 30 s and the old 10 s cap 1 s, so a 1.1 s stub still catches a return to it (SW-406).
test("a slow docker lookup still finds the workspace", async () => {
  process.env.DOCKER_DELAY = "1.1";
  process.env.WERKMEISTER_TIMEOUT_SCALE = "0.1";
  assert.deepEqual((await pause("demo")).containers, ["demo-db", "demo-api", "demo-install"]);
});

test("pause counts 409 as done; any other failure names it and keeps the record", async () => {
  reply = { "demo-db": 409 };
  await pause("demo");
  fs.rmSync(pausedFile);
  reset();
  reply = { "demo-api": 500 };
  await assert.rejects(pause("demo"), (e) => {
    assert.equal(e.code, "COMPOSE_PAUSE_FAILED");
    assert.match(e.message, /demo-api: cgroup freeze failed/);
    return true;
  });
  assert.deepEqual(calls.slice(-3), ["pause demo-install", "pause demo-api", "pause demo-db"]);
  assert.ok(readPaused(ws), "Resume can undo a partial pause");
});

test("resume unpauses, starts what was stopped meanwhile, skips a gone one, touches nothing else", async () => {
  await pause("demo");
  calls = [];
  markerAtCall = [];
  containers["demo-api"].state = "exited"; // the idle reaper, or ■ Stop
  delete containers["demo-db"];
  const r = await resume("demo");
  assert.deepEqual(r.containers, [
    { name: "demo-db", did: "missing" },
    { name: "demo-api", did: "started" },
    { name: "demo-install", did: "unpaused" },
  ]);
  assert.deepEqual(calls, ["start demo-api", "unpause demo-install"]);
  assert.equal(
    containers["demo-manual"].state,
    "paused",
    "paused by hand before Pause: left alone",
  );
  assert.ok(markerAtCall.every(Boolean), "the session stays held until the last container is back");
  assert.equal(readPaused(ws), null);
  await assert.rejects(resume("demo"), { code: "NOT_PAUSED" });
});

test("up and restart refuse while paused", async () => {
  await pause("demo");
  await assert.rejects(restart("demo"), { code: "PAUSED" });
  await assert.rejects(up("demo", ws), { code: "PAUSED" });
});

test("down ends a pause", async () => {
  await pause("demo");
  fs.writeFileSync(nudgeFile, "{}");
  await down("demo");
  assert.equal(readPaused(ws), null);
  assert.equal(fs.existsSync(nudgeFile), false);
});

const paused = (was_working) =>
  writePaused(ws, { at: new Date().toISOString(), containers: [], was_working });

test("resumeAndNudge: nothing to continue when Pause cut no turn", async () => {
  paused(false);
  assert.equal((await resumeAndNudge("demo-ws", ws, "demo")).nudge, "none");
  assert.equal(readLog(), "");
  assert.equal(fs.existsSync(nudgeFile), false);
});

// SW-397: the hooks' record can miss an open terminal session; a `claude` process in the
// workspace still means no headless `--resume` beside it.
// Fails, never skips: turbo caches a skip and replays it after the tool is back (SW-1027).
const needProcTools = () => {
  for (const b of ["ps", "lsof"])
    assert.equal(
      spawnSync("sh", ["-c", `command -v ${b}`]).status,
      0,
      `${b} is not on PATH (the core container gets lsof from the tools volume, SW-683)`,
    );
};
// A process `ps` lists as *name*, its cwd in the workspace. Not a `/bin/sleep` symlink: Ubuntu
// 26.04's multi-call coreutils picks the tool by argv[0], so `claude -> sleep` exits at once.
const openProcess = (name) =>
  spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    argv0: name,
    cwd: path.join(ws, ".werkmeister"),
  });
test("resumeAndNudge: an open claude process with no record gets a pending nudge", async (t) => {
  needProcTools();
  paused(true);
  const child = openProcess("claude");
  t.after(() => child.kill());
  assert.equal((await resumeAndNudge("demo-ws", ws, "demo")).nudge, "pending");
  assert.equal(readLog(), "", "no second claude on a live transcript");
  assert.equal(await claimResumeNudge("demo-ws"), RESUME_NUDGE);
});

// SW-488: in a `harness: codex` workspace the open session is a `codex` process, not `claude`.
test("resumeAndNudge: an open codex process in a codex workspace gets a pending nudge", async (t) => {
  needProcTools();
  paused(true);
  const yml = path.join(dot, "workspace.yml");
  fs.writeFileSync(yml, "feature: demo\nharness: codex\n");
  t.after(() => fs.writeFileSync(yml, "feature: demo\n"));
  // A missed guard would run `codex exec resume`: never the real one.
  const prevBin = process.env.CODEX_BIN;
  process.env.CODEX_BIN = path.join(bin, "claude");
  t.after(() =>
    prevBin === undefined ? delete process.env.CODEX_BIN : (process.env.CODEX_BIN = prevBin),
  );
  const child = openProcess("codex");
  t.after(() => child.kill());
  assert.equal((await resumeAndNudge("demo-ws", ws, "demo")).nudge, "pending");
  assert.equal(readLog(), "", "no headless codex beside the open one");
  assert.equal(await claimResumeNudge("demo-ws"), RESUME_NUDGE);
});

// SW-1156: a headless turn can't ask, so it carries the session's own `auto` mode; any other
// mode would refuse what the person approved interactively, so "continue" waits for them.
const projectDir = path.join(home, ".claude", "projects", ws.replace(/[^a-zA-Z0-9]/g, "-"));
const sessionInMode = (t, mode) => {
  fs.mkdirSync(projectDir, { recursive: true });
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));
  const line = (o) => `${JSON.stringify({ sessionId: "s-1", cwd: ws, ...o })}\n`;
  fs.writeFileSync(
    path.join(projectDir, "s-1.jsonl"),
    line({ type: "user", uuid: "u1", message: { role: "user", content: "start" } }) +
      (mode === undefined ? "" : line({ type: "user", uuid: "u2", permissionMode: mode })),
  );
};
// `claude` is spawned detached; give a slow first exec time to log (SW-67).
const waitLog = async () => {
  for (const end = Date.now() + 30_000; !readLog() && Date.now() < end; ) await sleep(50);
  return readLog();
};
test("SW-1156: resuming an auto-mode session continues it headless in auto mode", async (t) => {
  paused(true);
  sessionInMode(t, "auto");
  assert.equal((await resumeAndNudge("demo-ws", ws, "demo")).nudge, "headless");
  const log = await waitLog();
  assert.match(log, new RegExp(RESUME_NUDGE));
  assert.match(log, /--permission-mode auto /);
  assert.match(
    log,
    /--disallowedTools \S.*Bash\(werkmeister daemon restart:\*\).* --permission-mode auto /,
  );
  // SW-1299: the logged-in claude stays the person's to run, as in an autonomous workspace's settings.
  const wrapper = path.join(fs.realpathSync(ws), ".werkmeister", "bin", "with-temp-home");
  for (const rule of [wrapper, ".werkmeister/bin/with-temp-home"])
    assert.ok(log.includes(`Bash(${rule} --claude-token*)`), `${rule} --claude-token denied`);
  assert.match(log, /--resume s-1 /);
  assert.equal(fs.existsSync(nudgeFile), false);
  assert.ok(projectDir.startsWith(home), "the transcript is under the test's HOME");
});
for (const mode of ["default", "acceptEdits", "plan", "bypassPermissions", "dontAsk", undefined])
  test(`SW-1156: a session in ${mode ?? "no recorded"} mode gets a pending nudge, not a headless turn`, async (t) => {
    paused(true);
    sessionInMode(t, mode);
    const reporter = collectingReporter();
    const r = await withReporter(reporter, () => resumeAndNudge("demo-ws", ws, "demo"));
    assert.equal(r.nudge, "pending");
    assert.match(
      reporter.text(),
      new RegExp(
        `its last mode was ${mode ?? "not recorded"}; a headless turn can't ask for approval, ` +
          "so open the session to continue \\(claude --resume s-1\\)",
      ),
    );
    assert.equal(readLog(), "", "no headless turn that can't ask");
    assert.equal(await claimResumeNudge("demo-ws"), RESUME_NUDGE);
  });
// The containers are already unpaused by then, so a failed session lookup must not fail the resume.
test("SW-1156: resume whose session lookup fails leaves the nudge pending, no error", async () => {
  paused(true);
  const r = await resumeAndNudge("not-a-workspace", ws, "demo");
  assert.equal(r.nudge, "pending");
  assert.equal(readLog(), "", "no headless turn");
  assert.ok(fs.existsSync(nudgeFile));
});
test("SW-1156: claude-send to an auto-mode session keeps auto; another mode keeps acceptEdits", async (t) => {
  sessionInMode(t, "auto");
  await sendToClaudeSession("demo-ws", "hi");
  assert.match(await waitLog(), /--permission-mode auto /);
  fs.rmSync(claudeLog, { force: true });
  sessionInMode(t, "default");
  await sendToClaudeSession("demo-ws", "hi");
  const log = await waitLog();
  assert.match(log, /--permission-mode acceptEdits /);
  assert.doesNotMatch(log, /--disallowedTools/);
});
test("SW-1299: an auto-mode turn in a code worktree denies the workspace's wrapper, not the worktree's", async (t) => {
  const tree = path.join(ws, "repo");
  fs.mkdirSync(path.join(tree, ".werkmeister"), { recursive: true });
  t.after(() => fs.rmSync(tree, { recursive: true, force: true }));
  const treeProject = path.join(home, ".claude", "projects", tree.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(treeProject, { recursive: true });
  t.after(() => fs.rmSync(treeProject, { recursive: true, force: true }));
  const line = (o) => `${JSON.stringify({ sessionId: "s-1", cwd: tree, ...o })}\n`;
  fs.writeFileSync(
    path.join(treeProject, "s-1.jsonl"),
    line({ type: "user", uuid: "u1", message: { role: "user", content: "start" } }) +
      line({ type: "user", uuid: "u2", permissionMode: "auto" }),
  );
  await startTurn("demo-ws", tree, "hi", "s-1", null);
  const log = await waitLog();
  assert.match(log, /--permission-mode auto /);
  const wrapper = path.join(fs.realpathSync(ws), ".werkmeister", "bin", "with-temp-home");
  assert.ok(log.includes(`Bash(${wrapper} --claude-token*)`), log);
  assert.ok(
    !log.includes(`${path.join("repo", ".werkmeister", "bin")}`),
    "not the worktree's wrapper",
  );
});
test("SW-1156: an unattended turn ignores the session's auto mode", async (t) => {
  sessionInMode(t, "auto");
  await startTurn("demo-ws", ws, "callback", "s-1", null, { unattended: ws });
  const log = await waitLog();
  assert.match(log, /--allowedTools .* --permission-mode acceptEdits --resume s-1 callback/);
  assert.doesNotMatch(log, /--permission-mode auto/);
});

test("resumeAndNudge: a live session gets a pending nudge, claimed once", async () => {
  paused(true);
  writeSessions(ws, { "s-1": { status: "idle", at: new Date().toISOString() } });
  assert.equal((await resumeAndNudge("demo-ws", ws, "demo")).nudge, "pending");
  assert.equal(readLog(), "", "no second claude on a live transcript");
  assert.equal(await claimResumeNudge("demo-ws"), RESUME_NUDGE);
  assert.equal(await claimResumeNudge("demo-ws"), null);
});
