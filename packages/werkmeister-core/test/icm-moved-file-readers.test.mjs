// SW-1360: research and spec grep a moved or renamed file's old path for readers (tests read files by path).

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const SENTENCE =
  "When the change moves code to another file or renames a file, `git grep` the old path, and each moved name, across the whole repo, tests included, and list every file that reads it as a touch-point: a test can read a file by its path.";

test("feature research step 1 and spec step 1 carry the moved-file readers sentence", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-moved-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-moved-standards-"));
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
    const step1 = (d) =>
      fs
        .readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8")
        .split("\n")
        .find((l) => l.startsWith("1. ")) ?? "";
    assert.ok(
      step1("01_research").includes(`a test can pin the two as one string. ${SENTENCE}`),
      "01_research step 1",
    );
    assert.ok(
      step1("02_spec").includes(`what is explicitly out of scope. ${SENTENCE}`),
      "02_spec step 1",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});
