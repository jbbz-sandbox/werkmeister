// SW-1430: the idle reaper stops a container while a run waits on a human check, so the stages check
// `docker ps` and run `feature up --service <name>` before their first container test (as 04 step 2 does).

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const CHECK =
  /[Bb]efore the first container test, check `docker ps` and start the service's container with `werkmeister feature up --service <name>` if it is not running/;

async function render(workType) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-container-check-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-container-check-standards-"));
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
    const stages = fs.readdirSync(path.join(root, "stages")).sort();
    return Object.fromEntries(
      stages.map((d) => [d, fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8")]),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
}

/** The numbered process step of contract *c* that holds *text*. */
const stepOf = (c, text) => c.split("\n").find((l) => /^\d+\. /.test(l) && l.includes(text)) ?? "";

test("bugfix: 02_fix checks before its first container test (the red run) and its test step", async () => {
  const c = await render("bugfix");
  const fix = c["02_fix"];
  assert.match(stepOf(fix, "To show a test red"), CHECK, "02_fix red step");
  assert.match(stepOf(fix, "Before `werkmeister pr gate --tests`"), CHECK, "02_fix test step");
  assert.ok(
    fix.indexOf("To show a test red") < fix.indexOf("Before `werkmeister pr gate --tests`"),
    "02_fix: red step first",
  );
});

test("bugfix: 03_exercise checks in step 1, before rerunning the reproduction", async () => {
  const ex = (await render("bugfix"))["03_exercise"];
  assert.match(stepOf(ex, "Reload the running code"), CHECK, "03_exercise step 1");
  assert.ok(ex.search(CHECK) < ex.indexOf("Rerun the reproduction steps"), "03_exercise order");
});

test("feature and refactor carry the check too; the old unchecked clause is gone", async () => {
  const feature = await render("feature");
  const refactor = await render("refactor");
  for (const [d, c] of [
    ["feature/03_implement", feature["03_implement"]],
    ["refactor/02_implement", refactor["02_implement"]],
  ])
    assert.match(c, CHECK, d);
  for (const [d, c] of Object.entries({ ...feature, ...(await render("bugfix")), ...refactor }))
    assert.ok(!c.includes("run `werkmeister feature up` once first"), d);
});
