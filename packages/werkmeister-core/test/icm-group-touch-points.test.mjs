// SW-1268: a grouped bug run's reproduce stage names each ticket's touch points, so each commit reverts alone.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { withSandboxHome } from "./fixtures.mjs";

async function reproduce(extra) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-touch-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-touch-standards-"));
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
            inputs: { work_type: "bugfix", starting_prompt: "p", autonomous: "false", ...extra },
            configOverride: null,
          }),
        ),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    return fs.readFileSync(path.join(root, "stages", "01_reproduce", "CONTEXT.md"), "utf8");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
}

const TOUCH = /files, functions and workflow steps it edits/;

test("a grouped reproduce asks the proposed fix for each ticket's touch points and no adjacent lines", async () => {
  const c = await reproduce({ group: "SW-2,SW-3" });
  const step = c.split("\n").find((l) => l.includes("Write `output/repro.md`"));
  assert.match(
    step,
    /the proposed fix names, for each ticket \(the workspace's issue, then `SW-2`, `SW-3`\), the files, functions and workflow steps it edits, and states that no two tickets edit the same or adjacent lines, so each commit reverts alone/,
  );
  assert.match(
    step,
    /Where tickets must touch one line \(one `if:`\), give each condition a step or file of its own\./,
  );
});

test("an ungrouped reproduce has no touch-points text", async () => {
  assert.doesNotMatch(await reproduce({}), TOUCH);
});
