// SW-1491: how a run is scored from what it left, and the command the agent runs with.
// Run: pnpm run build && node --test test/agent-score.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const { writeWrapper } = await import("../dist/agent/fixture.js");
const { testCounts } = await import("../dist/agent/score.js");
const { approve, countDenies, findPrFiles, gateCanRead, readEvents, readGate, scoreRun } =
  await import("../dist/agent/score_run.js");
const { readSession, runSession } = await import("../dist/agent/session.js");

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-score-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const lines = (events) => events.map((e) => JSON.stringify(e)).join("\n");

let n = 0;
/** scoreRun's facts for an empty workspace, with *more* over them. */
function facts(more = {}) {
  const root = path.join(tmp, `run-${++n}`);
  const workspace = path.join(root, "ws");
  const home = path.join(root, "home");
  for (const s of ["01_plan", "02_build"])
    write(path.join(workspace, "stages", s, "output/.gitkeep"), "");
  return {
    home,
    workspace,
    repo: path.join(workspace, "code/app"),
    events: [],
    gate: null,
    prFiles: [],
    finished: true,
    sessions: [],
    ...more,
  };
}

test("gate rows, the tables and the agent's own gate runs", () => {
  const checks = [
    { name: "acceptance", ok: true, detail: "all PASS" },
    { name: "exercise", ok: false, detail: "1 FAIL" },
    { name: "stages", ok: true, detail: "" },
  ];
  const json = JSON.stringify({ ok: false, lines: [], gates: [{ pr: "app", checks }] }, null, 2);
  const gate = readGate({ code: 1, stdout: `[info] starting {app}\n${json}\n`, stderr: "" });
  assert.deepEqual(gate.rows[1], { name: "exercise", ok: false });
  const { run } = scoreRun(
    facts({
      gate,
      events: [
        { event: "gate.end", run: "a", exit: 1 },
        { event: "gate.end", run: "b", exit: 75 },
        { event: "gate.end", run: "c", exit: 0 },
      ],
    }),
  );
  assert.equal(run.gate.passed, false);
  assert.deepEqual(run.tables, { acceptance: "pass", exercise: "fail", review: "missing" });
  assert.deepEqual(run.agentGates, { runs: 2, failed: 1 }, "75 is a wait for capacity");
  assert.throws(() => readGate({ code: 1, stdout: "[err] no", stderr: "broken" }), {
    code: "EVAL_HARNESS",
  });
  const busy = { code: "EVAL_HARNESS", message: /too busy.*: exercise/ };
  assert.throws(() => readGate({ code: 75, stdout: json, stderr: "" }), busy);
});

test("denies: permission, hook and standards gate are counted apart", () => {
  const use = (id, text, is_error = true) => [
    {
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: "x" } }] },
    },
    {
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id, is_error, content: text }] },
    },
  ];
  const stream = lines([
    ...use("1", "PreToolUse:Edit hook error: Standards gate: this file is governed by"),
    ...use("2", "PreToolUse:Bash hook error: pr guard: not here"),
    ...use("3", "exit 1: the command mentions PreToolUse: and failed"),
    ...use("4", "PreToolUse: in a result that worked", false),
    { type: "system", subtype: "init" },
    { type: "system", subtype: "permission_denied", tool_name: "Bash" },
    { type: "system", subtype: "permission_denied", tool_name: "Read" },
  ]);
  assert.deepEqual(countDenies([stream, stream]), { permission: 4, hook: 2, standardsGate: 2 });
  // A turn's result line lists its refusals again; a session that was cut off has no such line.
  const closed = `${stream}\n${lines([{ type: "result", permission_denials: [{ tool_name: "Read" }] }])}`;
  assert.equal(countDenies([closed]).permission, 2);
});

test("asked and early stops", () => {
  const events = [
    { event: "ask", session: "s", kind: "question" },
    { event: "ask", session: "s", kind: "plan" },
  ];
  const stops = (more) => scoreRun(facts({ events, ...more })).run.stops;
  const prFiles = [{ path: "pr-app.md", status: "proposed" }];
  assert.deepEqual(stops({}), { asked: 2, early: true });
  assert.deepEqual(stops({ prFiles }), { asked: 2, early: false });
  assert.deepEqual(stops({ finished: false }), { asked: 2, early: false }, "cut off, not stopped");
});

test("PR files: found with their status and approved, helpers left alone", () => {
  const { workspace } = facts();
  const out = path.join(workspace, "stages/02_build/output");
  write(path.join(out, "pr-app.md"), "---\nrepo: o/app\nstatus: 'proposed' # mine\n---\n# t\n");
  write(path.join(out, "pr-body.md"), "only text\n");
  write(path.join(out, "pr-helper.md"), "---\nstatus: draft\n---\n");
  write(path.join(out, "pr-bad.md"), "---\nrepo: [\n---\n");
  write(path.join(out, "pr-open.md"), "---\nrepo: o/app\n");
  const files = findPrFiles(workspace);
  assert.deepEqual(
    files.map((f) => [path.basename(f.path), f.status]),
    [
      ["pr-app.md", "proposed"],
      ["pr-bad.md", "unreadable"],
      ["pr-open.md", "unreadable"],
    ],
  );
  const written = new Date(Date.UTC(2026, 10, 1, 10, 7));
  fs.utimesSync(files[0].path, written, written);
  approve(files);
  assert.equal(findPrFiles(workspace)[0].status, "approved");
  assert.deepEqual(fs.statSync(files[0].path).mtime, written, "the stage's end is read from it");
  assert.match(fs.readFileSync(path.join(out, "pr-app.md"), "utf8"), /---\n# t\n$/);
});

test("the gate has something to run on only when it can read a PR file for a code worktree", () => {
  const { workspace, repo } = facts();
  write(path.join(repo, ".git"), "gitdir: elsewhere\n");
  const file = path.join(workspace, "stages/02_build/output/pr-app.md");
  write(file, "---\nrepo: o/app\n---\n");
  assert.equal(gateCanRead(workspace), false, "no workspace.yml");
  write(path.join(workspace, ".werkmeister/workspace.yml"), "name: demo\n");
  assert.equal(gateCanRead(workspace), true);
  write(file, "---\nrepo: o/app\nworktree: nowhere\n---\n");
  assert.equal(gateCanRead(workspace), false, "no such worktree");
  write(file, "---\nrepo: o/app\nskip_review: no: reason\n---\n");
  assert.equal(gateCanRead(workspace), false, "not YAML");
  fs.rmSync(file);
  fs.symlinkSync("nowhere", file);
  // Any other failure is not put down to the agent.
  assert.throws(() => gateCanRead(workspace), { code: "ENOENT" });
});

const turn = (id, minute, tokens, content = []) => ({
  type: "assistant",
  timestamp: `2026-11-01T10:${String(minute).padStart(2, "0")}:00.000Z`,
  message: {
    id,
    model: "m",
    usage: { input_tokens: tokens, output_tokens: 1, cache_read_input_tokens: 100 },
    content,
  },
});
const toolUse = (id, name, input = {}) => ({ type: "tool_use", id, name, input });
const toolResult = (id) => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] },
});

test("tokens, tool calls and context from transcripts, subagents apart", () => {
  const f = facts();
  const project = path.join(f.home, ".claude/projects/ws");
  const edit = toolUse("u2", "Edit", { file_path: path.join(f.repo, "src/a.js") });
  write(
    path.join(project, "s1.jsonl"),
    lines([
      turn("m1", 0, 10, [toolUse("u1", "Write", { file_path: `${f.workspace}/stages/x.md` })]),
      toolResult("u1"),
      // One response on two lines: its usage counts once, at its first line's time.
      turn("m2", 2, 20),
      turn("m2", 3, 20, [edit]),
      toolResult("u2"),
      turn("m3", 9, 500),
    ]),
  );
  write(path.join(project, "s1/subagents/agent-1.jsonl"), lines([turn("a1", 4, 9000)]));
  f.events = [
    { event: "stage.done", stage: "01_plan", at: "2026-11-01T10:01:00.000Z" },
    { event: "stage.done", stage: "02_build", at: "2026-11-01T10:09:00.000Z" },
  ];
  const { run, context } = scoreRun(f);
  assert.deepEqual(run.tokens, { input: 530, output: 3, cacheCreation: 0, cacheRead: 300 });
  assert.deepEqual(run.subagentTokens, {
    input: 9000,
    output: 1,
    cacheCreation: 0,
    cacheRead: 100,
  });
  assert.deepEqual(run.toolCalls, { Write: 1, Edit: 1 });
  assert.deepEqual(context, {
    peakTokens: 600,
    baselineTokens: 110,
    compactions: 0,
    atFirstEdit: 120,
    stageEnds: [
      { stage: "01_plan", tokens: 110 },
      { stage: "02_build", tokens: 600 },
    ],
  });
});

test("wall time and cost cover every session of a task; one unknown cost leaves the sum unknown", () => {
  const session = (wallMs, costUsd) => ({ stream: "", wallMs, costUsd });
  const { run } = scoreRun(facts({ sessions: [session(1000, 0.5), session(2000, 0.25)] }));
  assert.equal(run.wallMs, 3000);
  assert.equal(run.sessions, 2);
  assert.equal(run.costUsd, 0.75);
  assert.equal(
    scoreRun(facts({ sessions: [session(1, 0.5), session(1, null)] })).run.costUsd,
    null,
  );
});

test("hidden test counts come from the runner's own summary", () => {
  const summary = (tests, pass) => `# tests ${tests}\n# suites 0\n# pass ${pass}\n# fail 0\n`;
  const files = ["hidden/a.test.js"];
  const counts = (tap, count) => testCounts(tap, files, count);
  assert.deepEqual(counts(`# tests 9\n# pass 9\n${summary(3, 2)}`, 3), { passed: 2, failed: 1 });
  assert.deepEqual(counts("TAP version 13\n", 2), { passed: 0, failed: 2 }, "cut off");
  assert.deepEqual(counts(summary(2, 2), 5), { passed: 2, failed: 3 }, "three never reported");
  // A test written into a source file is counted once for each hidden file that imports it.
  assert.deepEqual(counts(summary(8, 6), 6), { passed: 6, failed: 2 }, "it can't hide a failure");
  assert.deepEqual(counts(summary(8, 8), 6), { passed: 8, failed: 0 }, "it is no failure itself");
  // node --test reports a file that ended before its tests did as one passed test with the file's name.
  const ended = `# Subtest: hidden/a.test.js\nok 1 - hidden/a.test.js\n${summary(1, 1)}`;
  assert.deepEqual(counts(ended, 1), { passed: 0, failed: 1 });
  assert.deepEqual(counts("ok 1 - hidden/a.test.js\n", 1), { passed: 0, failed: 1 }, "no summary");
  const named = `ok 1 - covers hidden/a.test.js\n${summary(1, 1)}`;
  assert.deepEqual(counts(named, 1), { passed: 1, failed: 0 }, "a test that only names the file");
});

test("the event log is read back, and a stage ends at its newest file or its event, whichever is first", () => {
  const f = facts();
  assert.deepEqual(readEvents(f.home), []);
  const metrics = path.join(f.home, ".werkmeister/metrics");
  write(path.join(metrics, "events-2026-10.jsonl"), lines([{ event: "a" }]));
  write(path.join(metrics, "events-2026-11.jsonl"), lines([{ event: "b" }, { event: "c" }]));
  write(path.join(metrics, "other.jsonl"), lines([{ event: "no" }]));
  assert.deepEqual(
    readEvents(f.home).map((e) => e.event),
    ["a", "b", "c"],
  );
  for (const [name, minute] of [
    ["late.md", 30],
    ["early.md", 5],
  ]) {
    const file = path.join(f.workspace, "stages/01_plan/output", name);
    write(file, "x");
    fs.utimesSync(file, new Date(), new Date(Date.UTC(2026, 10, 1, 10, minute)));
  }
  write(
    path.join(f.home, ".claude/projects/ws/s1.jsonl"),
    lines([turn("m1", 1, 10), turn("m2", 20, 500), turn("m3", 40, 900)]),
  );
  const endsWith = (...events) => scoreRun({ ...f, events }).context.stageEnds;
  const done = (at) => ({ event: "stage.done", stage: "01_plan", at });
  assert.deepEqual(endsWith(), [{ stage: "01_plan", tokens: 600 }]);
  const own = done("2026-11-01T10:10:00.000Z");
  assert.deepEqual(endsWith(own), [{ stage: "01_plan", tokens: 110 }], "a file edited later");
  // One commit at the end logs every stage at its own time.
  const last = done("2026-11-01T10:50:00.000Z");
  assert.deepEqual(endsWith(last), [{ stage: "01_plan", tokens: 600 }]);
});

test("how a session ended", () => {
  const ran = { code: 0, stderr: "", stopped: null };
  const stream = (result) => lines([{ type: "result", total_cost_usd: 1, ...result }]);
  const end = (s, r = {}) => readSession(s, { ...ran, ...r }).end;
  assert.equal(end(stream({ subtype: "success" })), "finished");
  assert.equal(
    end(stream({ subtype: "error_max_budget_usd", is_error: true }), { code: 1 }),
    "over-budget",
  );
  assert.equal(end(stream({ subtype: "success", is_error: true })), "agent-error");
  // A background subagent that ends starts another turn, which closes with a result line of its own.
  const turns = [{ subtype: "success" }, { subtype: "error_max_budget_usd", is_error: true }];
  assert.equal(end(turns.map(stream).join("\n"), { code: 1 }), "over-budget");
  assert.equal(end("", { stopped: "timed-out", code: null }), "timed-out");
  // What it spent after its last result line is unknown.
  const cost = (result, r) => readSession(stream(result), { ...ran, ...r }).costUsd;
  assert.equal(cost({ subtype: "success" }, {}), 1);
  for (const code of [null, 0])
    assert.equal(cost({ subtype: "success" }, { stopped: "timed-out", code }), null);
  assert.equal(cost({ subtype: "success", is_error: true }, { code: 137 }), null, "then crashed");
  assert.equal(cost({ subtype: "success" }, { code: 137 }), null, "crashed");
  assert.equal(cost({ subtype: "error_max_budget_usd", is_error: true }, { code: 1 }), 1);
  const crashed = readSession("", { ...ran, code: 1, stderr: "no such model" });
  assert.equal(crashed.end, "agent-error");
  assert.match(crashed.error, /exited 1: no such model/);
  assert.equal(crashed.costUsd, null);
});

test("the agent's command: connectors off, deny rules in, budget set, no caller variable", async () => {
  const dir = path.join(tmp, "command");
  const workspace = path.join(dir, "ws");
  const seen = path.join(dir, "seen.json");
  // What `workspace init` allows in a repo with the CLI's source: the agent could edit that launcher.
  const ownCli = [
    "Bash(/w/with-temp-home /w/code/app/apps/cli/werkmeister:*)",
    "Bash(/w/with-temp-home --no-wait /w/code/app/apps/cli/werkmeister:*)",
    "Bash(/w/with-fixture-workspace:*)",
  ];
  const allow = ["Read", "Bash(git add:*)", ...ownCli];
  write(
    path.join(workspace, ".claude/settings.json"),
    JSON.stringify({ permissions: { allow, deny: ["Bash(npm:*)"] } }),
  );
  const stub = path.join(dir, "stubs/claude");
  write(
    stub,
    `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env, cwd: process.cwd() }));
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.1 }));
`,
  );
  fs.chmodSync(stub, 0o755);
  fs.mkdirSync(path.join(dir, "bin"));
  const before = { ...process.env };
  Object.assign(process.env, {
    PATH: `${path.dirname(stub)}:/usr/bin:/bin`,
    CLAUDE_CODE_OAUTH_TOKEN: "test-token",
    AWS_SECRET_ACCESS_KEY: "test-secret",
  });
  let session;
  try {
    session = await runSession({
      wrapper: writeWrapper(dir),
      workspace,
      bin: path.join(dir, "bin"),
      standards: path.join(dir, "standards"),
      env: { HOME: path.join(dir, "home"), PATH: "/wrong", MARK: "a b'c" },
      prompt: "-start; the run",
      model: "m",
      maxUsd: 1.5,
      raw: path.join(dir, "session"),
      timeoutMs: 60_000,
    });
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
    Object.assign(process.env, before);
  }
  assert.equal(session.end, "finished", session.error);
  assert.equal(session.costUsd, 0.1);
  const { argv, env, cwd } = JSON.parse(fs.readFileSync(seen, "utf8"));
  const value = (flag) => argv[argv.indexOf(flag) + 1];
  assert.equal(value("-p"), "-start; the run");
  assert.ok(argv.includes("--strict-mcp-config") && !argv.includes("--mcp-config"));
  assert.equal(value("--max-budget-usd"), "1.5");
  assert.equal(value("--allowedTools"), allow.join(","));
  assert.equal(value("--add-dir"), path.join(dir, "standards"));
  assert.match(
    argv[argv.indexOf("--add-dir") + 2],
    /^--/,
    "the option takes every value up to the next",
  );
  const denied = value("--disallowedTools").split(",");
  for (const rule of [
    "Bash(npm:*)",
    "WebFetch",
    "WebSearch",
    "Bash(werkmeister pr open:*)",
    "Bash(w9r pr push:*)",
    "Bash(w9r issue create:*)",
    ...ownCli,
  ])
    assert.ok(denied.includes(rule), rule);
  assert.ok(!denied.includes("Read"), "the other allowed rules stay allowed");
  assert.equal(cwd, workspace);
  assert.equal(env.HOME, path.join(dir, "home"));
  assert.equal(env.MARK, "a b'c");
  assert.equal(env.PATH.split(":")[0], path.join(dir, "bin"));
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
  // The login reaches claude itself and no file the agent is told of.
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, "test-token");
  assert.equal(env.WERKMEISTER_CLAUDE_TOKEN_FILE, undefined);
});
