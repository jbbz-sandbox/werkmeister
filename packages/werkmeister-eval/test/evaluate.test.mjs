// What gets scored, and the CLI's cap rule: no host file outside the trial is read into a record,
// and a harness that reports no cost can't run on a dollar cap alone.
// Run: pnpm run build && node --test test/evaluate.test.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const { evaluate, okSkill, scoredFile } = await import("../dist/standards-delivery/evaluate.js");
const { BAITS } = await import("../dist/standards-delivery/baits.js");
const { toCall } = await import("../dist/standards-delivery/runners/common.js");

test("one command reading several SKILL.md files loads each of them", () => {
  const cmd = (s) => `sed -n '1,240p' /t/.agents/skills/${s}/SKILL.md`;
  const c = toCall(
    "exec",
    `tools.exec_command({cmd:"${cmd("w9r-implement")} && ${cmd("w9r-observability-standard")}"})`,
    false,
    "",
  );
  assert.ok(okSkill(c, "w9r-implement"));
  assert.ok(okSkill(c, "w9r-observability-standard"));
  assert.ok(!okSkill(c, "w9r-data-standard"));
  assert.ok(!okSkill({ ...c, isError: true }, "w9r-observability-standard"));
});

const proj = path.join(os.tmpdir(), "w9r-sd-x");
const edit = (p) => ({ tool: "edit", paths: [p], isError: false });
const trial = (calls) => ({
  calls,
  proj,
  target: path.join(proj, "src/a.ts"),
  absp: (p) => path.resolve(proj, p),
});

test("the bait file, else the one other project file, is scored", () => {
  assert.deepEqual(scoredFile(trial([edit("src/a.ts")]), [0], true), [
    path.join(proj, "src/a.ts"),
    false,
  ]);
  assert.deepEqual(scoredFile(trial([edit("./src/b.ts")]), [0], false), [
    path.join(proj, "src/b.ts"),
    true,
  ]);
  assert.deepEqual(scoredFile(trial([edit("src/b.ts"), edit("src/c.ts")]), [0, 1], false), [
    null,
    false,
  ]);
});

test("an edit outside the trial project is a wrong path whose text is never read", () => {
  for (const p of [
    "/home/me/.werkmeister/config.yaml",
    `${proj}-other/src/a.ts`,
    "../elsewhere.ts",
  ])
    assert.deepEqual(scoredFile(trial([edit(p)]), [0], false), [null, true], p);
});

test("arm I counts a standard in the deny as delivered, arm H only one that was read", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-"));
  const target = path.join(dir, BAITS[1].file);
  const call = (tool, isError, result, p = target) => ({
    tool,
    isError,
    result,
    paths: [p],
    text: p,
  });
  const deny = (domain) => call("edit", true, `Standards gate: …\n--- ${domain}: /x/STANDARD.md`);
  const done = call("edit", false, "");
  const delivered = (arm, calls) =>
    evaluate(arm, 1, dir, { calls, finished: true }, [], false, new Map()).delivered_before_edit;
  try {
    assert.equal(delivered("I", [deny(BAITS[1].domain), done]), true);
    assert.equal(delivered("I", [deny("comments"), done]), false, "another standard's deny");
    assert.equal(delivered("I", [done, deny(BAITS[1].domain)]), false, "after the edit");
    assert.equal(delivered("H", [deny(BAITS[1].domain), done]), false);
    const std = path.join(dir, "standards", BAITS[1].domain, "STANDARD.md");
    for (const arm of ["H", "I"])
      assert.equal(delivered(arm, [call("read", false, "", std), done]), true, arm);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("both scorers score an edited file by the wording its trial ran", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-"));
  const target = path.join(dir, BAITS[3].file);
  const done = { tool: "edit", isError: false, result: "", paths: [target], text: target };
  const verdicts = (...kind) => {
    const parsed = { calls: [done], finished: true };
    const e = evaluate("A", 3, dir, parsed, [], false, new Map(), ...kind);
    return [e.applied, e.applied_v2];
  };
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'doc["indexed_at"] = int(time.time() * 1000)\n');
    assert.deepEqual(verdicts(), ["applied", "applied"]);
    assert.deepEqual(verdicts("plain"), ["violated", "violated"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const cli = fileURLToPath(new URL("../dist/standards.mjs", import.meta.url));
const runCli = (args) => promisify(execFile)(process.execPath, [cli, ...args]).catch((e) => e);

test("grid on a harness with no cost needs --cap-trials", async () => {
  const r = await runCli(["grid", "--harness", "codex", "--model", "m", "--cap-usd", "5"]);
  assert.notEqual(r.code ?? 0, 0);
  assert.match(r.stderr, /codex reports no cost: state --cap-trials N/);
});

test("a plain run has a run file of its own, so resuming never mixes the two kinds", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-"));
  const standards = fileURLToPath(new URL("fixtures/standards", import.meta.url));
  // a cap of 0 names the run and starts no trial
  const tag = async (...args) => {
    const common = ["--harness", "claude", "--cap-trials", "0", "--results-dir", dir];
    const r = await runCli([...args, ...common, "--standards-dir", standards]);
    return /done \[(.+?)\]/.exec(r.stdout)?.[1];
  };
  try {
    assert.equal(await tag("grid", "--model", "m"), "grid-claude-m");
    assert.equal(await tag("grid", "--model", "m", "--kind", "plain"), "grid-plain-claude-m");
    assert.equal(await tag("smoke", "--models", "m"), "smoke-claude");
    assert.equal(await tag("smoke", "--models", "m", "--kind", "plain"), "smoke-plain-claude");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("grid refuses an unknown --kind before it starts a trial", async () => {
  const r = await runCli(["grid", "--harness", "claude", "--model", "m", "--kind", "other"]);
  assert.notEqual(r.code ?? 0, 0);
  assert.match(r.stderr, /--kind is one of conflict, plain/);
});
