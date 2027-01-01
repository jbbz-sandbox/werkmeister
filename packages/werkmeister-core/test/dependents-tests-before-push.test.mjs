// SW-1766: a review fix in core was pushed with only core's tests run; the CLI test that reaches it failed in CI.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { buildPrRulesMd } from "../dist/pr_rules.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const RULE =
  /Before a fix is pushed to an open PR, run the tests of each package that uses the changed code, not only those of the package it is in\./g;

test("rule 5 says it once", () => {
  const rule5 = buildPrRulesMd("")
    .split("\n")
    .find((l) => l.startsWith("5. "));
  assert.equal(rule5.match(RULE)?.length, 1);
});

for (const [workType, dir] of [
  ["bugfix", "02_fix"],
  ["incident", "02_fix"],
])
  test(`${workType}: the fix stage says it once`, async () => {
    await withSandboxHome(async (home) => {
      const root = fs.mkdtempSync(path.join(home, "ws-"));
      withReporter(collectingReporter(), () =>
        strategyById("icm").init({
          workspaceRoot: root,
          workspaceName: "demo",
          repos: [["repo", "me/demo"]],
          task: "t",
          meta: { FEATURE: "demo", SERVICES: "api" },
          inputs: { work_type: workType, starting_prompt: "p", autonomous: "false" },
          hasServiceMap: false,
          configOverride: null,
        }),
      );
      const text = fs.readFileSync(path.join(root, "stages", dir, "CONTEXT.md"), "utf8");
      assert.equal(text.match(RULE)?.length, 1);
    });
  });
