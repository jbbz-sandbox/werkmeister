// SW-1301: a widened pre-approved input that writes a file also lists what later commands do with its content.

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
  "For a value that writes or edits a file, also list which later commands read that file and what its content can steer them to (paths, branches, statuses, commands), and treat each as reachable.";

test("bugfix reproduce, fix and the exercise review brief carry the file-write reach sentence", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-reach-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-reach-standards-"));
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
            inputs: { work_type: "bugfix", starting_prompt: "p", autonomous: "false" },
            configOverride: null,
          }),
        ),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    const read = (d) => fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8");
    const step = (c, re) => c.split("\n").find((l) => re.test(l)) ?? "";
    // The allowlist step in reproduce and fix, each followed by the new sentence.
    for (const d of ["01_reproduce", "02_fix"])
      assert.ok(
        step(read(d), /defaults to an allowlist/).includes(
          `A blocklist needs a stated reason. ${SENTENCE}`,
        ),
        d,
      );
    assert.ok(
      step(read("03_exercise"), /Review the diff/).includes(
        `treat each that leaves the workspace or its temp HOME as Must fix. ${SENTENCE}"`,
      ),
      "03_exercise review brief",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});
