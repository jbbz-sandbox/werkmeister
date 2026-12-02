// SW-1277: `pr gate --tests` runs the exercise and review table checks on files already written,
// so a malformed table fails before the PR file is approved, not first at `pr open`.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { gateTests } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const BAD =
  "## Gate\n\n| check | result |\n|---|---|\n| revert | each of 5 commits reverts alone |\n";
const GOOD = "## Gate\n\n| check | result |\n|---|---|\n| revert | PASS |\n";

/** Each stage output named *name* in the icm fixture (the `--gate` fixture seeds the propose stage's). */
const outputs = (ws, name) =>
  fs
    .readdirSync(path.join(ws, "stages"))
    .map((d) => path.join(ws, "stages", d, "output", name))
    .filter((p) => fs.existsSync(p));

/** `gateTests` on an icm `--gate` fixture after *edit* rewrites its stage outputs. */
const gateAfter = (edit) =>
  withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      edit(fx.workspace);
      const g = await gateTests(fx.workspace);
      const passKept = fs.existsSync(
        path.join(fx.workspace, ".werkmeister", "logs", "gate-pass-app.json"),
      );
      return { ok: g.ok, out: g.lines.join("\n"), passKept };
    },
    { gate: true, workspace: { context_strategy: "icm" } },
  );

const writeAll = (ws, name, text) => {
  const files = outputs(ws, name);
  assert.ok(files.length, `the fixture seeds ${name}`);
  for (const p of files) fs.writeFileSync(p, text);
};

test("pr gate --tests fails an exercise.md result that is neither PASS nor FAIL, naming the row", async () => {
  const { ok, out, passKept } = await gateAfter((ws) => writeAll(ws, "exercise.md", BAD));
  assert.equal(ok, false, out);
  // SW-1397: the table check stops the gate before any lint or test row, so there is no pass to keep.
  assert.equal(passKept, false, "no row ran, so no gate pass record");
  assert.match(
    out,
    /✗ exercise: stages\/[\w-]+\/output\/exercise\.md has a result `each of 5 commits reverts alone` that is neither PASS nor FAIL under "## Gate": \| revert \| each of 5 commits reverts alone \|/,
  );
  assert.match(out, /✓ review: /);
  assert.doesNotMatch(out, /[✓✗] (acceptance|approved|stages|push|clean):/);
});

test("pr gate --tests runs the table checks with no PR file", async () => {
  const { ok, out } = await gateAfter((ws) => {
    writeAll(ws, "exercise.md", BAD);
    for (const d of fs.readdirSync(path.join(ws, "stages")))
      for (const f of fs.readdirSync(path.join(ws, "stages", d, "output")))
        if (/^pr.*\.md$/.test(f)) fs.rmSync(path.join(ws, "stages", d, "output", f));
  });
  assert.equal(ok, false, out);
  assert.match(out, /✗ exercise: .*each of 5 commits reverts alone/);
});

test("pr gate --tests passes an exercise.md with only PASS/FAIL result cells", async () => {
  const { ok, out } = await gateAfter((ws) => writeAll(ws, "exercise.md", GOOD));
  assert.equal(ok, true, out);
  assert.match(out, /✓ exercise: stages\/[\w-]+\/output\/exercise\.md all PASS/);
});

test("pr gate --tests fails a review.md of prose alone with `has no PASS row`", async () => {
  const { ok, out } = await gateAfter((ws) =>
    writeAll(ws, "review.md", "No findings; looks good.\n"),
  );
  assert.equal(ok, false, out);
  assert.match(out, /✗ review: stages\/[\w-]+\/output\/review\.md has no PASS row/);
});

test("pr gate --tests adds no table row when neither file is written yet", async () => {
  const { ok, out } = await gateAfter((ws) => {
    for (const name of ["exercise.md", "review.md"])
      for (const p of outputs(ws, name)) fs.rmSync(p);
  });
  assert.equal(ok, true, out);
  assert.doesNotMatch(out, /[✓✗] (exercise|review):/);
});
