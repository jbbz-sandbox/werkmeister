// SW-1426: `pr autosquash` refuses a fold that changes a generated file (SW-1346), so the grouped-run
// contracts and PR rule 5 name `pr rebase --autosquash <repo>` for that fixup.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const FOLD_GENERATED =
  "when the fixup changes a file `.gitattributes` marks `linguist-generated` (a man page, `docs/cli-reference.md`, a snapshot) and a service of the repo has a registry `regenerate:`, run `werkmeister pr rebase --autosquash <repo>` instead: it asks first, folds the same way and regenerates at each commit, where `pr autosquash` refuses";
const RULE_5 =
  "`werkmeister pr autosquash [repo]`; when the fixup changes a file `.gitattributes` marks `linguist-generated` and a service of the repo has a registry `regenerate:`, `werkmeister pr rebase --autosquash [repo]` instead, which asks first and regenerates at each commit)";

async function render(workType, group) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-fold-gen-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-fold-gen-standards-"));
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
            inputs: { work_type: workType, starting_prompt: "p", autonomous: "false", group },
            configOverride: null,
          }),
        ),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    const stages = fs.readdirSync(path.join(root, "stages")).sort();
    const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
    return {
      contracts: Object.fromEntries(stages.map((d) => [d, read(`stages/${d}/CONTEXT.md`)])),
      prRules: read("_shared/pr-rules.md"),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
}

test("grouped bugfix: 02_fix, 03_exercise and 04_propose name pr rebase --autosquash for a generated-file fixup", async () => {
  const { contracts, prRules } = await render("bugfix", "SW-2");
  for (const d of ["02_fix", "03_exercise", "04_propose"])
    assert.ok(contracts[d].includes(FOLD_GENERATED), d);
  assert.ok(prRules.includes(RULE_5), "_shared/pr-rules.md rule 5");
});

test("grouped feature: 03_implement and 04_propose name it too", async () => {
  const { contracts } = await render("feature", "SW-2");
  for (const d of ["03_implement", "04_propose"])
    assert.ok(contracts[d].includes(FOLD_GENERATED), d);
});

test("ungrouped bugfix: no contract folds, so none names it; rule 5 still does", async () => {
  const { contracts, prRules } = await render("bugfix", "");
  for (const [d, c] of Object.entries(contracts))
    assert.ok(!c.includes("pr rebase --autosquash <repo>"), d);
  assert.ok(prRules.includes(RULE_5), "_shared/pr-rules.md rule 5");
});
