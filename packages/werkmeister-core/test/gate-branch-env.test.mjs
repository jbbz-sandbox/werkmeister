// SW-1439: a branch that adds an `environment:` var to its services.yaml runs that service's row
// in a container started from compose.gate.yml (SW-118), so the row sees the var before merge.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import { gateTests } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

// The row passes only while compose.gate.yml (beside the worktree) carries the branch's new var.
const ROW = "grep -q FIXTURE_FLAG ../compose.gate.yml";
const branch = `services:\n  lib:\n    type: cli\n    path: packages/lib\n    test: ${ROW}\n    environment:\n      FIXTURE_FLAG: "1"\nrepo:\n  path_mappings:\n    packages/lib: lib\n`;

/** `pr gate --tests` after the branch's fragment adds FIXTURE_FLAG; the fake docker's calls. */
const gate = (opts = {}) =>
  withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      fx.applyFragmentChange();
      const { ok, lines } = await gateTests(fx.workspace);
      return {
        ok,
        out: lines.join("\n"),
        calls: fs.readFileSync(fx.dockerLog, "utf8").split("\n"),
      };
    },
    { gate: true, execRuns: true, fragmentChange: branch, staleCompose: true, ...opts },
  );

const gateUp = (c) => /compose -f \S*compose\.gate\.yml .*up .*lib/.test(c);

test("a branch adding an env var its test needs passes that row from compose.gate.yml (SW-1439)", async () => {
  const { ok, out, calls } = await gate();
  assert.equal(ok, true, out);
  const up = calls.findIndex(gateUp);
  const row = calls.findIndex((c) => c.startsWith("exec demo-lib") && c.includes(ROW));
  assert.ok(up >= 0 && row > up, calls.join("\n"));
});

test("a skip_tests service whose branch env changed never runs its row in compose.yml's container (SW-1439)", async () => {
  const { out, calls } = await gate({ prLines: ["skip_tests:", "  lib: checked by hand"] });
  const up = calls.findIndex(gateUp);
  const row = calls.findIndex((c) => c.startsWith("exec demo-lib") && c.includes(ROW));
  // Either the row is skipped, or it runs in the container recreated with the branch's settings.
  assert.ok(row < 0 || (up >= 0 && row > up), `${out}\n---\n${calls.join("\n")}`);
});
