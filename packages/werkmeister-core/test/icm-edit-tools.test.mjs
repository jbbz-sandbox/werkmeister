// SW-1278: the build stages' Pre-approved line bans perl/sed substitutions on code.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

/** The `## Pre-approved` section of each named stage of a fresh *workType* icm workspace. */
async function preApproved(workType, stages) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-edit-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-edit-standards-"));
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
            inputs: { work_type: workType, starting_prompt: "p", autonomous: "false" },
            configOverride: null,
          }),
        ),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    return stages.map((d) => {
      const c = fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8");
      return [
        d,
        c.slice(c.indexOf("## Pre-approved"), c.indexOf("\n## ", c.indexOf("## Pre-approved") + 1)),
      ];
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
}

const RULE =
  /Edit code with Edit or Write, never a `perl -pi` or `sed -i` substitution .*; sed only for a one-line literal edit of a non-code file outside the code worktrees\. A hook refuses `sed -i`, `perl -pi`, `cp`, `mv` and shell redirects into a code worktree \(SW-1357\)\./;

test("02_fix, 03_exercise and 03_implement pre-approve no perl or sed substitution on code", async () => {
  const sections = [
    ...(await preApproved("bugfix", ["02_fix", "03_exercise"])),
    ...(await preApproved("feature", ["03_implement"])),
  ];
  for (const [d, s] of sections) assert.match(s, RULE, d);
});
