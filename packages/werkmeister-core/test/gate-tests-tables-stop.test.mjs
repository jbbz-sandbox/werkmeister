// SW-1397: `pr gate --tests` ran every lint and test row (~15 min) before failing on an exercise.md
// result that was neither PASS nor FAIL. It now stops on a failed table check before any row, as `pr gate` does.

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

/** `gateTests` on an icm `--gate` fixture after *edit*; the docker execs it made. */
const gateAfter = (edit) =>
  withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      edit(fx.workspace);
      const g = await gateTests(fx.workspace);
      const log = fs.existsSync(fx.dockerLog) ? fs.readFileSync(fx.dockerLog, "utf8") : "";
      const execs = log.split("\n").filter((c) => c.startsWith("exec "));
      return { ok: g.ok, out: g.lines.join("\n"), execs };
    },
    { gate: true, execRuns: true, workspace: { context_strategy: "icm" } },
  );

const writeAll = (ws, name, text) => {
  const stages = path.join(ws, "stages");
  let n = 0;
  for (const d of fs.readdirSync(stages)) {
    const p = path.join(stages, d, "output", name);
    if (!fs.existsSync(p)) continue;
    fs.writeFileSync(p, text);
    n++;
  }
  assert.ok(n, `the fixture seeds ${name}`);
};

test("pr gate --tests stops on a bad exercise table before any lint or test row (SW-1397)", async () => {
  const { ok, out, execs } = await gateAfter((ws) => writeAll(ws, "exercise.md", BAD));
  assert.equal(ok, false, out);
  assert.match(out, /✗ exercise: .*neither PASS nor FAIL/);
  assert.match(out, /✗ tests: not run — fix the rows above first/);
  assert.deepEqual(execs, [], "no lint or test row ran");
});

test("pr gate --tests stops on a review.md with no PASS row before any row (SW-1397)", async () => {
  const { ok, out, execs } = await gateAfter((ws) =>
    writeAll(ws, "review.md", "No findings; looks good.\n"),
  );
  assert.equal(ok, false, out);
  assert.match(out, /✗ review: .*has no PASS row/);
  assert.deepEqual(execs, [], "no lint or test row ran");
});
