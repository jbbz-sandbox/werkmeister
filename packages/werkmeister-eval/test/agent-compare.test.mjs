// SW-1491: the results file, and what `eval compare` makes of two.
// Run: pnpm run build && node --test test/agent-compare.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const { compareResults, readResults } = await import("../dist/agent/index.js");
const { claimResults, rawDir, resultsPath, saveResults, treeHash } = await import(
  "../dist/agent/results.js"
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-compare-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const usage = (input) => ({ input, output: 0, cacheCreation: 0, cacheRead: 0 });
const task = (name, o = {}) => ({
  task: name,
  workType: "bugfix",
  repeat: 1,
  status: "finished",
  error: null,
  success: {
    passed: o.passed ?? true,
    hiddenTests: { passed: 3, failed: 0 },
    unchanged: [],
    forbidden: [],
  },
  run: {
    gate: { passed: true, rows: [] },
    tables: { acceptance: "pass", exercise: "pass", review: "pass" },
    agentGates: { runs: 0, failed: 0 },
    prFile: "proposed",
    denies: { permission: 0, hook: 0, standardsGate: 7 },
    stops: { asked: 0, early: false },
    sessions: 1,
    toolCalls: { Edit: 2 },
    wallMs: 60_000,
    tokens: usage(o.tokens ?? 1000),
    subagentTokens: usage(0),
    costUsd: o.cost === undefined ? 1 : o.cost,
  },
  standards: o.standards ?? null,
  context: {
    peakTokens: 5000,
    baselineTokens: 100,
    compactions: 0,
    atFirstEdit: null,
    stageEnds: [],
  },
  ...o.entry,
});
const results = (tasks, more = {}) => ({
  version: 1,
  suite: "standard",
  startedAt: "2026-11-01T10:00:00.000Z",
  werkmeister: { version: "1.0.0", commit: "a".repeat(40), dirty: false },
  standardsCommit: null,
  harness: "claude",
  harnessVersion: "1",
  model: "m1",
  contextStrategy: "icm",
  newSessionAt: [],
  repeats: 1,
  capUsd: 10,
  taskUsd: 4,
  timeoutMin: 45,
  spentUsd: 1,
  stopped: null,
  tasks,
  ...more,
});
/** The text of the block that *heading* starts. */
const block = (text, heading) =>
  text.split("\n\n").find((b) => b.startsWith(heading)) ?? assert.fail(`no ${heading}:\n${text}`);

test("compare keeps standards in their own table", () => {
  const verdict = (v) => [{ case: "service/flaky-call", verdict: v }];
  const text = compareResults(
    results([task("one", { standards: verdict("applied") })]),
    results([task("one", { standards: verdict("violated") })]),
  );
  for (const heading of ["one", "Total of 1 task"]) {
    assert.match(block(text, heading), /passed +1\/1 → 1\/1/);
    assert.doesNotMatch(block(text, heading), /applied|violated|flaky-call/);
  }
  const standards = block(text, "Standards followed");
  assert.match(standards, /service\/flaky-call +applied 1 → 0, violated 0 → 1/);
  assert.match(standards, /total +applied 1 → 0, violated 0 → 1/);
});

test("repeats are means and shares, and the total adds the tasks' means", () => {
  const a = results([
    task("one", { tokens: 1000, cost: 1 }),
    task("one", { tokens: 3000, cost: 2, passed: false }),
    task("two", { tokens: 1000, cost: 1 }),
  ]);
  const b = results([task("one", { tokens: 1000 }), task("two", { tokens: 500, cost: 0.5 })]);
  const text = compareResults(a, b);
  assert.match(block(text, "one"), /passed +1\/2 → 1\/1/);
  assert.match(block(text, "one"), /tokens +2\.0k → 1\.0k \(-1\.0k, -50%\)/);
  assert.match(block(text, "one"), /denies +0 → 0 \(same\)/, "the standards gate is no refusal");
  assert.match(block(text, "Total of 2 tasks"), /tokens +3\.0k → 1\.5k \(-1\.5k, -50%\)/);
  assert.match(block(text, "Total of 2 tasks"), /cost +\$2\.50 → \$1\.50 \(-\$1\.00, -40%\)/);
});

test("tasks that can't be compared are named and left out of the total", () => {
  const notRun = { entry: { status: "not-run", success: null, run: null, context: null } };
  const a = results([task("both"), task("cut"), task("old")]);
  const b = results([task("both", { cost: null }), task("cut", notRun), task("new")]);
  const text = compareResults(a, b);
  assert.match(block(text, "cut"), /1 not run or not scored in b\n.*left out of the total/);
  assert.match(block(text, "old"), /only in a/);
  assert.match(block(text, "new"), /only in b/);
  assert.match(block(text, "Total of 1 task"), /cost +\$1\.00 → -$/m, "no figure, not a saving");
  assert.match(compareResults(a, results([task("new")])), /No task was scored in both files/);
});

test("a run that Claude Code failed is not averaged in, and one with no cost leaves the cost open", () => {
  const a = results([task("one"), task("one")]);
  const outage = { entry: { status: "agent-error", error: "401" } };
  const failed = compareResults(
    a,
    results([task("one"), task("one", { tokens: 0, passed: false, ...outage })]),
  );
  assert.match(block(failed, "one"), /1 not run or not scored in b/);
  assert.match(block(failed, "one"), /passed +2\/2 → 1\/1/);
  assert.match(block(failed, "one"), /tokens +1\.0k → 1\.0k \(same\)/);
  const timedOut = { cost: null, entry: undefined };
  const open = compareResults(a, results([task("one"), task("one", timedOut)]));
  assert.match(block(open, "one"), /cost +\$1\.00 → -$/m);
});

test("compare names the settings that differ", () => {
  const a = results([task("one")]);
  assert.match(compareResults(a, a), /Warning: no setting differs/);
  const one = compareResults(a, results([task("one")], { contextStrategy: "jit" }));
  assert.match(one, /Settings that differ\n {2}context strategy +icm → jit/);
  assert.doesNotMatch(one, /Warning/);
  const two = compareResults(
    a,
    results([task("one")], {
      model: "m2",
      werkmeister: { version: "1.0.0", commit: "b".repeat(40), dirty: true },
    }),
  );
  assert.match(two, /werkmeister +1\.0\.0 aaaaaaaa → 1\.0\.0 bbbbbbbb \(uncommitted changes\)/);
  assert.match(two, /Warning: 2 settings differ/);
});

test("compare sees an uncommitted edit to a standard, and doesn't vouch for an uncommitted build", () => {
  const tree = (files) => {
    const dir = fs.mkdtempSync(path.join(tmp, "tree-"));
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    fs.symlinkSync("nowhere", path.join(dir, "link"));
    return dir;
  };
  const before = treeHash(tree({ "service/STANDARD.md": "a", ".git/index": "1" }));
  assert.equal(treeHash(tree({ "service/STANDARD.md": "a", ".git/index": "2" })), before);
  assert.equal(treeHash(tree({ "service/STANDARD.md": "a", "service/.DS_Store": "x" })), before);
  const after = treeHash(tree({ "service/STANDARD.md": "b", ".git/index": "1" }));
  assert.notEqual(after, before);
  assert.notEqual(treeHash(tree({ "service/OTHER.md": "a" })), before, "renamed");

  const standardsCommit = "c".repeat(40);
  const run = (more) => results([task("one")], { standardsCommit, ...more });
  const edited = compareResults(run({ standardsHash: before }), run({ standardsHash: after }));
  assert.match(edited, /standards +cccccccc, files \w{8} → cccccccc, files \w{8}/);
  assert.doesNotMatch(edited, /Warning/);

  // What neither file can tell is said, whatever else differs, and never put down to chance.
  const unsure = (text, what) => {
    assert.match(text, what);
    assert.doesNotMatch(text, /chance/);
  };
  const build = { version: "1.0.0", commit: "a".repeat(40), dirty: true };
  const dirty = (model) => run({ standardsHash: before, werkmeister: build, model });
  const builds = /Warning: both runs had uncommitted changes to werkmeister/;
  unsure(compareResults(dirty("m1"), dirty("m1")), builds);
  unsure(compareResults(dirty("m1"), dirty("m2")), builds);

  // A file from before the hash was recorded.
  const old = compareResults(run({}), run({ standardsHash: after }));
  unsure(old, /Warning: .*uncommitted edits to the standards/);
  assert.doesNotMatch(old, /Settings that differ/);
  const plain = results([task("one")], { standardsHash: before });
  assert.match(compareResults(results([task("one")]), plain), /standards +none → files \w{8}/);
});

test("two runs never share a file", () => {
  const at = new Date("2026-11-01T10:11:12.345Z");
  assert.match(resultsPath("standard", at), /\/evals\/standard-20261101-101112\.json$/);
  const file = path.join(tmp, "nested/r.json");
  claimResults(file);
  assert.equal(fs.statSync(rawDir(file)).mode & 0o777, 0o700);
  saveResults(file, results([task("one")]));
  assert.throws(() => claimResults(file), { code: "EVAL_RESULTS" });
  assert.equal(readResults(file).tasks.length, 1, "the first run's file is untouched");
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ["r", "r.json"]);
  assert.throws(() => claimResults(path.join(tmp, "r.txt")), { code: "EVAL_USAGE" });
});

test("a refused run leaves neither the file nor the folder behind", () => {
  const dir = path.join(tmp, "half");
  const file = path.join(dir, "r.json");
  fs.mkdirSync(dir);
  fs.writeFileSync(file, "mine");
  assert.throws(() => claimResults(file), { code: "EVAL_RESULTS" });
  assert.deepEqual(fs.readdirSync(dir), ["r.json"]);
  assert.equal(fs.readFileSync(file, "utf8"), "mine");
  fs.rmSync(file);
  fs.mkdirSync(rawDir(file));
  assert.throws(() => claimResults(file), { code: "EVAL_RESULTS" });
  assert.deepEqual(fs.readdirSync(dir), ["r"]);
});

test("compare refuses another file", () => {
  const file = path.join(tmp, "other.json");
  for (const text of [
    "not json",
    "[]",
    JSON.stringify(results([task("one")], { version: 2 })),
    JSON.stringify(results([task("one")], { tasks: undefined })),
    JSON.stringify(results([task("one")], { newSessionAt: undefined })),
    JSON.stringify(results([task("one")], { harnessVersion: undefined })),
    JSON.stringify(results([task("one")], { taskUsd: undefined })),
    JSON.stringify(results([task("one")], { timeoutMin: "45" })),
    JSON.stringify(results([task("one", { entry: { success: {} } })])),
    JSON.stringify(results([task("one", { entry: { context: {} } })])),
    JSON.stringify(results([task("one")], { werkmeister: { version: "1.0.0" } })),
    JSON.stringify(results([task("one")], { standardsCommit: 1 })),
    JSON.stringify(results([task("one")], { standardsHash: 1 })),
    JSON.stringify(results([task("one", { entry: { run: { gate: null } } })])),
    JSON.stringify(results([task("one", { entry: { status: "fine" } })])),
  ]) {
    fs.writeFileSync(file, text);
    assert.throws(
      () => readResults(file),
      (e) => e.code === "EVAL_RESULTS" && e.message.includes(file),
      text.slice(0, 60),
    );
  }
  assert.throws(() => readResults(path.join(tmp, "none.json")), { code: "EVAL_RESULTS" });
});
