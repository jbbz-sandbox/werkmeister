// SW-1491: what the agent can reach in its fixture, and what is left when a child or the harness itself fails.
// Run: pnpm run build && node --test test/agent-fixture.test.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const { callerEnv, runChild } = await import("../dist/agent/child.js");
const { keepFirst, standardsCopy, standIn, writeWrapper } = await import(
  "../dist/agent/fixture.js"
);
const { allScored, runSuite } = await import("../dist/agent/index.js");
const { checkLogin, endGroup, runSession } = await import("../dist/agent/session.js");

const SUITES = fileURLToPath(new URL("../suites", import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-fixture-")));
const before = { ...process.env };
after(() => {
  for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
  Object.assign(process.env, before);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const script = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o755 });
  return file;
};
const exec = (file, args, cwd = tmp, { input = "", env } = {}) =>
  new Promise((resolve) => {
    const options = { cwd, timeout: 20_000, env: { ...process.env, ...env } };
    const child = execFile(file, args, options, (error, stdout, stderr) =>
      resolve({ code: error ? error.code : 0, stdout, stderr }),
    );
    // A command that reads no input can exit first, which fails the write.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
/** False for a zombie too: a container's first process may never collect it. */
const isRunning = async (pid) => {
  const { stdout } = await exec("ps", ["-o", "stat=", "-p", String(pid)]);
  return stdout.trim() !== "" && !stdout.trim().startsWith("Z");
};
/** Makes *text* the `claude` that the harness finds; the caller's other tools stay out of PATH's first folder. */
const useClaude = (name, text) => {
  const bin = path.join(tmp, name, "stubs");
  script(path.join(bin, "claude"), text);
  // macOS has none in the folders below, and no test here runs a command under it.
  script(path.join(bin, "timeout"), "#!/bin/sh\n");
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "test-token";
};

test("the werkmeister stand-in passes on the workspace's own commands and refuses the rest", async () => {
  const root = path.join(tmp, "build");
  script(path.join(root, "werkmeister"), '#!/bin/sh\necho "ran $*"\n');
  const log = path.join(tmp, "calls");
  const workspace = path.join(tmp, "demo");
  const inside = path.join(workspace, "code/app");
  const beside = path.join(tmp, "demo-2");
  for (const d of [inside, beside]) fs.mkdirSync(d, { recursive: true });
  const link = path.join(workspace, "link");
  fs.symlinkSync(beside, link);
  const file = script(path.join(tmp, "stand-in"), standIn({ root }, workspace, log, {}));
  const allowed = [
    "pr gate --json",
    "pr status",
    "feature up",
    "feature up --service app",
    "feature restart demo",
    "feature stop",
    "feature status",
    "feature logs app",
    "feature services",
    "issue start",
    "issue view",
    "notes context",
    "internal gate",
    "internal pr-guard",
    "internal agent-state",
    "internal session-end",
    "skills sync",
    "standards check",
    "standards match",
    "status",
    "workspace init",
    "workspace init --refresh-issue",
    "workspace init --prune-context",
    "workspace init --labels focus",
    "workspace context",
    "workspace prompt",
  ];
  for (const args of allowed) {
    const ran = await exec(file, args.split(" "), args === "status" ? workspace : inside);
    assert.deepEqual([ran.code, ran.stdout], [0, `ran ${args}\n`], args);
  }
  const attached = await exec(file, ["pr", "gate", "--detach", "--tests", "a b"], inside);
  assert.equal(attached.stdout, "ran pr gate --tests a b\n", "a detached gate outlives the run");
  const refused = [
    // Another workspace, by folder or by option.
    ["workspace init", beside],
    ["status", tmp],
    ["feature up demo-2 -w ../demo-2"],
    ["feature up -w../demo-2"],
    ["feature up -vw ../demo-2"],
    ["feature up --workspace=../demo-2"],
    ["status", link],
    ["workspace prompt --start ../demo-2"],
    ["workspace init --config ../demo-2/x.yml"],
    ["workspace init --feature demo-2"],
    ["workspace init --feature demo-2 --task Fix init"],
  ];
  for (const args of [
    // `infra` names the machine's shared proxy and daemon.
    "feature up infra",
    "feature restart infra",
    "feature stop --if-idle infra",
    "infra up",
    "issue start SW-1",
    "issue view SW-1",
    "issue create",
    "pr open",
    "workspace close",
    "machine clean",
  ])
    refused.push([args]);
  for (const [args, cwd = inside] of refused) {
    // PWD as a shell's `cd` leaves it, with the link still in it.
    const ran = await exec(file, args.split(" "), cwd, { env: { PWD: cwd } });
    assert.deepEqual([ran.code, ran.stdout], [1, ""], args);
    assert.match(ran.stderr, /switched off in an eval run/, args);
  }
  await exec(file, ["notes", "add", "two\nlines"], inside);
  const calls = fs.readFileSync(log, "utf8").trim().split("\n");
  assert.equal(calls.length, allowed.length + refused.length + 2, "one line for every call");

  // A hook's input names its workspace too.
  const hook = (input) => exec(file, ["internal", "agent-state"], inside, { input });
  for (const input of ["", "{}", "null", "not json", JSON.stringify({ cwd: inside })])
    assert.equal((await hook(input)).code, 0, input);
  for (const cwd of [beside, link, path.join(tmp, "gone")])
    assert.equal((await hook(JSON.stringify({ cwd }))).code, 1, cwd);
});

test("the stand-in's variables are the fixture's, whatever the caller sets", async () => {
  const dir = path.join(tmp, "variables");
  const workspace = path.join(dir, "ws");
  fs.mkdirSync(workspace, { recursive: true });
  script(path.join(dir, "werkmeister"), "#!/bin/sh\ncat\necho\nenv\nexit 2\n");
  const own = {
    HOME: "/fixture's home",
    WERKMEISTER_CONFIG_FILE: "/fixture/config.yaml",
    WERKMEISTER_HOST: "http://127.0.0.1:1",
    WERKMEISTER_WORKSPACES_ROOT: "",
    DOCKER_HOST: "unix:///fixture.sock",
    CLAUDE_PROJECT_DIR: "",
  };
  const file = script(
    path.join(dir, "stand-in"),
    standIn({ root: dir }, workspace, path.join(dir, "log"), own),
  );
  const gone = ["WERKMEISTER_FEATURE", "DOCKER_CONTEXT", "GIT_DIR"];
  const kept = {
    WERKMEISTER_NO_WAIT: "1",
    WERKMEISTER_TEMP_HOME: "/temp",
    WERKMEISTER_HOOK_HARNESS: "claude",
  };
  const env = { ...kept };
  for (const name of [...Object.keys(own), ...gone]) env[name] = "/other";
  for (const args of [["status"], ["internal", "gate"]]) {
    const { code, stdout } = await exec(file, args, workspace, { input: "{}", env });
    const seen = stdout.split("\n");
    for (const [name, value] of Object.entries(own)) assert.ok(seen.includes(`${name}=${value}`));
    assert.ok(!stdout.includes("/other"), stdout);
    for (const [name, value] of Object.entries(kept))
      assert.ok(seen.includes(`${name}=${value}`), `${name} stays`);
    assert.equal(code, 2, "a hook's exit code says whether it denies");
    assert.ok(stdout.startsWith("{}"), "the input is passed on");
  }
});

test("only a real process group is ended", (t) => {
  const kill = t.mock.method(process, "kill", () => true);
  const file = path.join(tmp, "agent-pid");
  endGroup(file);
  // kill(-0) would end the harness's own group, and kill(-1) everything the user runs.
  for (const text of ["", "0\n", "1\n", "-5\n", "x\n"]) {
    fs.writeFileSync(file, text);
    endGroup(file);
  }
  assert.equal(kill.mock.callCount(), 0);
  fs.writeFileSync(file, "4242\n");
  endGroup(file);
  assert.deepEqual(kill.mock.calls[0].arguments, [-4242, "SIGKILL"]);
});

test("a login shell that finds the real commands first stops the run", async () => {
  const dir = path.join(tmp, "login it's");
  const bin = path.join(dir, "bin");
  for (const name of ["gh", "docker", "werkmeister", "w9r"]) script(path.join(bin, name), "");
  const keep = async (shell) => {
    const home = fs.mkdtempSync(path.join(dir, "home-"));
    await keepFirst(bin, { ...callerEnv(), HOME: home, SHELL: shell });
    return home;
  };
  const home = await keep("/bin/bash");
  // zsh may not be installed here, so each file is read by sh.
  for (const file of [".zprofile", ".zshrc", ".bash_profile", ".bashrc", ".profile"]) {
    const found = await exec("sh", ["-c", '. "$1"; command -v gh', "sh", path.join(home, file)]);
    assert.equal(found.stdout.trim(), path.join(bin, "gh"), file);
  }
  for (const unusable of ["/bin/false", "/no/such/zsh"]) await keep(unusable);
  const banner = '#!/bin/sh\necho welcome\nexec bash "$@"\n';
  await keep(script(path.join(dir, "banner/bash"), banner));
  const real = script(path.join(dir, "real/zsh"), "#!/bin/sh\necho /usr/bin/gh\n");
  await assert.rejects(keep(real), { code: "EVAL_HARNESS", message: /\/usr\/bin\/gh/ });
});

test("the agent's copy of the standards has no eval cases and no history", () => {
  const { keep } = standardsCopy("/tree");
  for (const file of ["/tree", "/tree/service/STANDARD.md", "/tree/service/references/eval.md"])
    assert.equal(keep(file), true, file);
  for (const file of ["/tree/service/eval", "/tree/service/eval/a/good.ts", "/tree/.git/HEAD"])
    assert.equal(keep(file), false, file);
});

test("a child ends at its limit, and with everything it started", async () => {
  const run = (text, timeoutMs, signal) =>
    runChild("sh", ["-c", text], { cwd: tmp, env: callerEnv(), timeoutMs, signal });
  const limited = await run("echo started; sleep 300", 2000);
  assert.deepEqual([limited.code, limited.stdout], [null, "started\n"]);

  const left = await run('sleep 300 & echo "$!"', 60_000);
  assert.equal(left.code, 0);
  assert.equal(await isRunning(Number(left.stdout)), false);

  const why = new Error("stop");
  await assert.rejects(run("sleep 300", 60_000, AbortSignal.abort(why)), why);
  await assert.rejects(
    runChild(path.join(tmp, "no-such"), [], { cwd: tmp, env: callerEnv(), timeoutMs: 60_000 }),
    { code: "ENOENT" },
  );
});

test("a process the agent leaves running ends with its session", async () => {
  const dir = path.join(tmp, "leftover");
  const workspace = path.join(dir, "ws");
  fs.mkdirSync(path.join(workspace, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(dir, "home"));
  fs.writeFileSync(
    path.join(workspace, ".claude/settings.json"),
    JSON.stringify({ permissions: { allow: [], deny: [] } }),
  );
  const result = { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.1 };
  const pidFile = path.join(dir, "pid");
  useClaude(
    "leftover",
    `#!/bin/sh\nsleep 300 >/dev/null 2>&1 &\necho $! >'${pidFile}'\necho '${JSON.stringify(result)}'\n`,
  );
  const options = {
    wrapper: writeWrapper(dir),
    workspace,
    bin: path.join(dir, "bin"),
    env: { HOME: path.join(dir, "home") },
    prompt: "go",
    model: "m",
    maxUsd: 1,
    raw: path.join(dir, "session"),
    timeoutMs: 60_000,
  };
  const late = await runSession({ ...options, signal: AbortSignal.abort() });
  assert.equal(late.end, "interrupted", "stopped before the session began");
  const session = await runSession(options);
  assert.equal(session.end, "finished", session.error);
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  assert.ok(pid > 1);
  const running = await isRunning(pid);
  if (running) process.kill(pid, "SIGKILL");
  assert.equal(running, false);
});

test("a claude that doesn't start is the harness's failure, not a missing login", async () => {
  const dir = path.join(tmp, "broken");
  useClaude("broken", "#!/bin/sh\necho 'bad install' >&2\nexit 1\n");
  await assert.rejects(checkLogin(writeWrapper(dir)), (e) => {
    assert.equal(e.code, "EVAL_HARNESS");
    assert.match(e.message, /does not start here: [\s\S]*bad install/);
    return true;
  });
  // The wrapper exits 2 for no claude as well as for no login.
  const wrapper = script(
    path.join(dir, "no-claude"),
    '#!/bin/sh\n[ "$1" != --claude-token ] || { echo "no claude on PATH" >&2; exit 2; }\nexit 127\n',
  );
  await assert.rejects(checkLogin(wrapper), { code: "EVAL_HARNESS", message: /no claude on PATH/ });

  const ready = script(path.join(dir, "ready"), "#!/bin/sh\necho 1\n");
  assert.equal(await checkLogin(ready), "1");
  // As on a Mac without coreutils, where the gate's test row would fail for every agent.
  const bare = path.join(dir, "bare");
  fs.mkdirSync(bare);
  fs.symlinkSync("/bin/sh", path.join(bare, "sh"));
  process.env.PATH = bare;
  // callerEnv adds node's own folder, which can hold a `timeout` too.
  const node = process.execPath;
  process.execPath = path.join(bare, "node");
  try {
    await assert.rejects(checkLogin(ready), {
      code: "EVAL_HARNESS",
      message: /no `timeout` on PATH/,
    });
  } finally {
    process.execPath = node;
  }
});

test("a workspace that can't be set up is a harness error, is not scored and leaves nothing", async () => {
  const dir = path.join(tmp, "no-build");
  useClaude("no-build", "#!/bin/sh\necho 1\n");
  const temp = path.join(dir, "tmp");
  const root = path.join(dir, "build");
  for (const d of [temp, root]) fs.mkdirSync(d);
  process.env.TMPDIR = temp;
  const lines = [];
  const { results } = await runSuite({
    suite: "standard",
    suitesDir: SUITES,
    build: { root, version: "0", commit: "c", dirty: false },
    capUsd: 4,
    out: path.join(dir, "r.json"),
    progress: (line) => lines.push(line),
  });
  assert.deepEqual(
    results.tasks.map((t) => t.status),
    ["harness-error", "harness-error", "harness-error"],
    lines.join("\n"),
  );
  assert.match(results.tasks[0].error, /workspace init --no-build exited 1/);
  assert.equal(results.spentUsd, 0);
  assert.equal(allScored(results), false);
  assert.deepEqual(fs.readdirSync(temp), []);
});

// The built CLI runs real tasks in its own eval.test.ts. Here the workspace commands are a stub, so this is only the harness.
test("a task split over two sessions spends one budget, is scored, and the cap stops the next task", async () => {
  const dir = path.join(tmp, "split");
  const calls = path.join(dir, "calls");
  useClaude(
    "split",
    `#!${process.execPath}
const fs = require("node:fs");
const value = (name) => process.argv[process.argv.indexOf(name) + 1];
if (process.argv[2] === "--version") return console.log("1");
const earlier = fs.existsSync(${JSON.stringify(calls)}) ? fs.readFileSync(${JSON.stringify(calls)}, "utf8").split("\\n").length - 1 : 0;
const first = earlier % 2 === 0;
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify([value("-p"), value("--max-budget-usd")]) + "\\n");
// The second task's PR file names no code worktree, so the gate has nothing to run on.
const name = earlier < 2 ? "app" : "nowhere";
// The agent's own gate used up the one rerun that a busy Mac gets.
fs.writeFileSync(".werkmeister/mac-load-reruns-app", "1");
// Copying this for the record fails, after the scoring.
if (earlier === 2) require("node:child_process").execFileSync("mkfifo", [".werkmeister/notes"]);
if (first) fs.writeFileSync("stages/01_fix/output/notes.md", "done");
else fs.writeFileSync("stages/02_propose/output/pr-" + name + ".md", "---\\nrepo: o/app\\nstatus: draft\\n---\\n");
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: first ? 1 : 0.5 }));
`,
  );
  const temp = path.join(dir, "tmp");
  const root = path.join(dir, "build");
  fs.mkdirSync(temp);
  script(
    path.join(root, "dist/main.js"),
    `const fs = require("node:fs");
const command = process.argv.slice(2).join(" ");
if (command === "workspace init --no-build") {
  for (const s of ["01_fix", "02_propose"]) fs.mkdirSync("stages/" + s + "/output", { recursive: true });
  fs.mkdirSync(".claude", { recursive: true });
  fs.writeFileSync(".claude/settings.json", '{"permissions":{"allow":["Read"],"deny":[]}}');
  fs.mkdirSync(".werkmeister", { recursive: true });
  fs.writeFileSync(".werkmeister/workspace.yml", "name: demo\\n");
} else if (command === "workspace prompt --args") console.log('{"prompt":"do the ticket"}');
else if (command === "pr gate --json") {
  const approved = fs.readFileSync("stages/02_propose/output/pr-app.md", "utf8").includes("status: approved");
  const ok = approved && !fs.existsSync(".werkmeister/mac-load-reruns-app");
  console.log(JSON.stringify({ ok, gates: [{ checks: [{ name: "approved", ok }] }] }, null, 2));
} else process.exit(1);
`,
  );
  process.env.TMPDIR = temp;
  const progress = [];
  const { file, results } = await runSuite({
    suite: "standard",
    suitesDir: SUITES,
    build: { root, version: "0", commit: "c", dirty: false },
    capUsd: 6,
    newSessionAt: [2],
    out: path.join(dir, "r.json"),
    progress: (line) => progress.push(line),
  });
  const [task, badPrFile, last] = results.tasks;
  assert.equal(task.status, "finished", task.error);
  assert.equal(badPrFile.status, "finished", badPrFile.error);
  assert.match(progress.join("\n"), /clean-up: .*notes/, "its record could not be copied");
  assert.deepEqual(badPrFile.run.gate, { passed: false, rows: [] });
  assert.equal(badPrFile.run.prFile, "draft");
  assert.equal(last.status, "not-run");
  const sessions = fs.readFileSync(calls, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(sessions.slice(0, 2), [
    [
      "do the ticket\n\nStop once stages/01_fix/output/ is written: a new session goes on from there.",
      "4",
    ],
    ["do the ticket", "3"],
  ]);
  assert.equal(results.spentUsd, 3);
  assert.match(results.stopped, /^\$3\.00 spent/);
  assert.equal(task.success.passed, false, "the agent changed no code");
  assert.deepEqual(task.run.gate, { passed: true, rows: [{ name: "approved", ok: true }] });
  assert.deepEqual(
    [task.run.sessions, task.run.costUsd, task.run.prFile, task.run.stops.early],
    [2, 1.5, "draft", false],
  );
  const raw = path.join(dir, "r", `${task.task}-1`);
  for (const kept of ["changes.diff", "gate.json", "hidden-tests.tap", "session-2.jsonl", "stages"])
    assert.ok(fs.existsSync(path.join(raw, kept)), kept);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), results);
  assert.deepEqual(fs.readdirSync(temp), []);
});
