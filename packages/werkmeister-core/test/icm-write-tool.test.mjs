// SW-1721: a heredoc of stage notes quoted a command an ask rule names; the unattended run waited six hours at the prompt.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

for (const work_type of ["feature", "bugfix"])
  test(`every ${work_type} contract has stage outputs written with a tool, never a heredoc`, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-write-tool-"));
    const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-write-tool-standards-"));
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
              inputs: { work_type, starting_prompt: "p", autonomous: "true" },
              configOverride: null,
            }),
          ),
        { config: `overrides:\n  standards_dir: ${std}\n` },
      );
      const stages = fs.readdirSync(path.join(root, "stages"));
      assert.ok(stages.length > 0);
      for (const stage of stages)
        assert.match(
          fs.readFileSync(path.join(root, "stages", stage, "CONTEXT.md"), "utf8"),
          /^- Every other command asks\. .*[Ww]rite every file, stage outputs included, with Write or Edit, never `cat >` or any heredoc: an ask or deny rule can match a command the text only quotes, and an unattended run then waits/m,
          stage,
        );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(std, { recursive: true, force: true });
    }
  });
