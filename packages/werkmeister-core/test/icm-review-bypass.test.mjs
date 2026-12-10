// SW-1311: a review fix that adds an exception to a refusal is tested as a bypass before it lands.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { templateFor } from "../dist/strategies/icm_templates.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const RULE =
  /Before applying a review fix that adds an exception to a refusal, deny rule or permission check \(a new `continue`, an early `return`, a skipped case\), write a test that tries to use the exception as a bypass, and apply the fix only if that test shows the guarded action still does not run\./;

const vars = {
  at: (n) => `../${n}`,
  repos: "`../../repo/`",
  restart: "r",
  standards: "",
  autonomous: false,
  group: [],
};

test("every ICM review step carries the bypass test rule", () => {
  for (const [wt, name] of [
    ["feature", "implement"],
    ["refactor", "implement"],
    ["bugfix", "exercise"],
  ]) {
    const steps = templateFor(wt)
      .find((s) => s.name === name)
      .contract(vars)
      .process.join("\n");
    assert.match(steps, RULE, `${wt}/${name}`);
  }
});

test("a generated feature 03_implement/CONTEXT.md has it in step 10, the review step", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-bypass-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-bypass-standards-"));
  try {
    await withSandboxHome(
      () =>
        withReporter(collectingReporter(), async () =>
          strategyById("icm").init({
            workspaceRoot: root,
            workspaceName: "demo",
            repos: [["repo", "me/demo"]],
            task: "t",
            meta: { FEATURE: "demo", SERVICES: "api" },
            inputs: { work_type: "feature", starting_prompt: "p", autonomous: "false" },
            configOverride: null,
          }),
        ),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    const c = fs.readFileSync(path.join(root, "stages", "03_implement", "CONTEXT.md"), "utf8");
    const step = c.split("\n").find((l) => l.startsWith("10. "));
    assert.match(step, /^10\. Review the diff: /);
    assert.match(step, RULE);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});
