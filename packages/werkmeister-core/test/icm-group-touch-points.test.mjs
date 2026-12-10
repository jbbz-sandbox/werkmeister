// SW-1268: a grouped bug run's reproduce stage names each ticket's touch points, so each commit reverts alone.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const reproduce = (extra) => stage("bugfix", "01_reproduce", extra);

async function stage(work_type, dir, extra) {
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
            inputs: { work_type, starting_prompt: "p", autonomous: "false", ...extra },
            configOverride: null,
          }),
        ),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    return fs.readFileSync(path.join(root, "stages", dir, "CONTEXT.md"), "utf8");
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

// SW-1331: grouped feature and refactor runs plan several tickets too, in the spec and scope stages.
for (const [work_type, dir, line] of [
  ["feature", "02_spec", "Write `output/spec.md`"],
  ["refactor", "01_scope", "Write `output/scope.md`"],
]) {
  test(`a grouped ${work_type} ${dir} names each ticket's touch points; an ungrouped one doesn't`, async () => {
    const step = (await stage(work_type, dir, { group: "SW-2,SW-3" }))
      .split("\n")
      .find((l) => l.includes(line));
    assert.match(
      step,
      /for each ticket \(the workspace's issue, then `SW-2`, `SW-3`\), the files, functions and workflow steps it edits, and states that no two tickets edit the same or adjacent lines/,
    );
    assert.doesNotMatch(await stage(work_type, dir, {}), TOUCH);
  });
}
