// SW-1340: a grouped reproduce writes each ticket's failing test in a file of its own, as 02_fix requires.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

async function step2(extra) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-per-ticket-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-per-ticket-standards-"));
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
    return fs
      .readFileSync(path.join(root, "stages", "01_reproduce", "CONTEXT.md"), "utf8")
      .split("\n")
      .find((l) => l.startsWith("2. "));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
}

const PER_TICKET =
  /This is a grouped PR: write each ticket's failing test in a test file of its own from the start, as the fix stage's grouped-PR rule requires\./;

test("a grouped reproduce's step 2 puts each ticket's failing test in its own file", async () => {
  const step = await step2({ group: "SW-2,SW-3" });
  assert.match(step, /^2\. Write the smallest failing test/);
  assert.match(step, PER_TICKET);
});

test("an ungrouped reproduce's step 2 doesn't", async () => {
  assert.doesNotMatch(await step2({}), PER_TICKET);
});
