// SW-1337: a grouped run checks revert-alone after each ticket commit, and research flags a wide rename.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const PER_COMMIT =
  "After each ticket's commit, run `werkmeister pr gate --revert-only` alone, as its own Bash call, and fix a commit that does not revert alone before starting the next ticket.";
const WIDE_RENAME =
  "This is a grouped PR: when a ticket renames or moves code across 10 or more files, say so in `decisions.md` and plan its commit last, or propose taking it out of the group.";

async function render(group) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-revert-step-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-revert-step-standards-"));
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
            inputs: { work_type: "feature", starting_prompt: "p", autonomous: "false", group },
            configOverride: null,
          }),
        ),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    const read = (d) => fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8");
    return { research: read("01_research"), implement: read("03_implement") };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
}

test("grouped feature: implement checks each commit; research step 6 flags a wide rename", async () => {
  const { research, implement } = await render("SW-2");
  assert.ok(implement.includes(PER_COMMIT), "03_implement");
  const step6 = research.split("\n").find((l) => l.startsWith("6. ")) ?? "";
  assert.ok(step6.endsWith(WIDE_RENAME), "01_research step 6");
});

test("ungrouped feature: neither sentence", async () => {
  const { research, implement } = await render("");
  assert.ok(!implement.includes("--revert-only"), "03_implement");
  assert.ok(!research.includes("10 or more files"), "01_research");
});
