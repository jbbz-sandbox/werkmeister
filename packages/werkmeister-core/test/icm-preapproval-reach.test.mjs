// SW-1356: every stage that can decide a grant lists the command's reach and never pre-approves branch code.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const RULE =
  "A new or changed command proposed for an allow rule lists its reach in the form the review step's brief uses: its arguments, the files and env vars it reads, the files it writes, the processes it starts, and the later commands that read what it writes. A command that runs the branch's own code (a build, a test, a script from the worktree), or reaches the docker socket or the real `~/.werkmeister`, is not pre-approved: it asks each time.";

async function render(workType) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-grant-reach-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-grant-reach-standards-"));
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
    const dirs = fs.readdirSync(path.join(root, "stages"));
    return Object.fromEntries(
      dirs.map((d) => [d, fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8")]),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
}

for (const [workType, stages, design] of [
  ["feature", ["01_research", "02_spec", "03_implement"], "01_research"],
  ["bugfix", ["01_reproduce", "02_fix"], "01_reproduce"],
  // Refactor's review is in 02_implement, so the rule names no stage number.
  ["refactor", ["02_implement"], null],
]) {
  test(`${workType}: grant-deciding stages carry the reach and branch-code rule`, async () => {
    const text = await render(workType);
    for (const d of stages) assert.ok(text[d].includes(RULE), `${workType}/${d}`);
    // It follows the unattended sentence, which stays glued to the allowlist step (SW-1208's test).
    if (design)
      assert.ok(
        text[design].includes(`unless the design says why not. ${RULE}`),
        `${workType}/${design}`,
      );
  });
}
