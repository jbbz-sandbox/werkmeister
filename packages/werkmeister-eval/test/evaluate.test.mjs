// What gets scored, and the CLI's cap rule: no host file outside the trial is read into a record,
// and a harness that reports no cost can't run on a dollar cap alone.
// Run: pnpm run build && node --test test/evaluate.test.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const { okSkill, scoredFile } = await import("../dist/standards-delivery/evaluate.js");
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

test("grid on a harness with no cost needs --cap-trials", async () => {
  const cli = fileURLToPath(new URL("../dist/standards.mjs", import.meta.url));
  const run = (args) => promisify(execFile)(process.execPath, [cli, ...args]).catch((e) => e);
  const r = await run(["grid", "--harness", "codex", "--model", "m", "--cap-usd", "5"]);
  assert.notEqual(r.code ?? 0, 0);
  assert.match(r.stderr, /codex reports no cost: state --cap-trials N/);
});
