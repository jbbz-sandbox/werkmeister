// SW-1703: a commit and a rebase meant for the code worktree ran in the record repo, whose branch has the same name.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

test("AGENTS.md says once, after the worktree rows, that a changing git command names its repo", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-git-repo-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-git-repo-standards-"));
  try {
    await withSandboxHome(
      () =>
        withReporter(collectingReporter(), async () =>
          strategyById("icm").init({
            workspaceRoot: root,
            workspaceName: "demo",
            repos: [
              ["repo", "me/demo"],
              ["other", "me/demo"],
            ],
            task: "t",
            meta: { FEATURE: "demo", SERVICES: "api" },
            inputs: { work_type: "feature", starting_prompt: "p", autonomous: "false" },
            configOverride: null,
          }),
        ),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    const lines = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8").split("\n");
    const rule = "every git command that changes something names its repo";
    const at = lines.findIndex((l) => l.includes(rule));
    assert.ok(at > 0, "the rule is there");
    assert.equal(lines.filter((l) => l.includes(rule)).length, 1);
    assert.match(lines[at], /`git -C <worktree path>`/);
    assert.match(lines[at - 1], /\| code worktree/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});
