// SW-1694: `Other option:` names an option nobody chose, like `Alternative:`, so it promises no follow-up.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";
import { clean, DIFF_API, deps, gate, icmWorkspace } from "./gate-helpers.mjs";

pinWerkmeisterRoot();

async function followUps(answer) {
  const ws = icmWorkspace();
  try {
    fs.writeFileSync(
      path.join(ws, "stages", "01_research", "output", "decisions.md"),
      `# d\n\n## 6. Should triage also cover the known-issues project?\nstatus: decided\n\n${answer}\n`,
    );
    const g = await gate(ws, deps([DIFF_API]));
    return g.checks.find((c) => c.name === "follow-ups");
  } finally {
    clean(ws);
  }
}

test("gate: an unchosen `Other option:` line promises no follow-up (SW-1694)", async () => {
  for (const other of [
    // sw-1557's question 6, as written.
    "Other option: leave triage on the file only, and file a follow-up ticket.",
    "Other options: leave triage on the file only, or file a follow-up ticket.",
    "**Other option:** file a follow-up ticket.",
    "- Other option: file a follow-up ticket.",
    "Other option: leave triage on the file only,\nand file a follow-up ticket.",
  ]) {
    const row = await followUps(`**Recommended:** yes.\n${other}`);
    assert.equal(row.ok, true, `${other}\n${row.detail}`);
  }
});

test("gate: a follow-up promised in the decided answer still needs its key (SW-1694)", async () => {
  for (const answer of [
    "**Recommended:** yes, and file a follow-up ticket.\nOther option: do nothing.",
    "Other option: do nothing.\n\nYes, and file a follow-up ticket.",
    "Other option: do nothing.\n**Decided:** yes, and file a follow-up ticket.",
    "**Decided:** the other option.\n\nOther option: file a follow-up ticket.",
  ])
    assert.equal((await followUps(answer)).ok, false, answer);
});

test("the research contract names one label for an option not chosen (SW-1694)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "option-label-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "option-label-standards-"));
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
    const text = fs.readFileSync(path.join(root, "stages/01_research/CONTEXT.md"), "utf8");
    const step = text.split("\n").find((l) => l.includes("Write `output/decisions.md`")) ?? "";
    assert.match(step, /each option not chosen on a line that starts `Alternative:`/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});
