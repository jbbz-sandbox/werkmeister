// SW-1567: agents ran `git -c core.hooksPath=… …` into the deny rule `Bash(git -c:*)`; no contract said it is blocked.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { AUTONOMOUS_DENY } from "../dist/harness/autonomous_deny.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

test("every stage's Pre-approved section names `git -c` as denied and gives the plain form", async () => {
  assert.ok(AUTONOMOUS_DENY.includes("Bash(git -c:*)"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-git-c-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-git-c-standards-"));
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
            inputs: { work_type: "bugfix", starting_prompt: "p", autonomous: "true" },
            configOverride: null,
          }),
        ),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    const stages = fs.readdirSync(path.join(root, "stages"));
    assert.equal(stages.length, 4);
    for (const d of stages) {
      const c = fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8");
      const from = c.indexOf("## Pre-approved");
      assert.ok(
        c
          .slice(from, c.indexOf("\n## ", from))
          .includes(
            "`git -c …` is denied (in an interactive workspace it asks): run plain `git -C <worktree> …`.",
          ),
        d,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});
