// SW-1687: runs filled their context with source files, docs and tickets printed whole; the rule covered test logs only.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { ICM_TEMPLATES } from "../dist/strategies/icm_templates.js";
import { exportWorkflow, strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const RULE =
  "Long command output (source files, docs, contracts, ticket text, test logs) goes to a file: read back only the part you need.";
const GROUP_RULE = "In a grouped PR, read one ticket's code at a time";

/** Init an icm workspace under *home*, a grouped PR when *group* names a member; returns its root. */
function initWs(home, workType, group) {
  const root = fs.mkdtempSync(path.join(home, "ws-"));
  fs.mkdirSync(path.join(root, ".werkmeister"));
  fs.writeFileSync(
    path.join(root, ".werkmeister", "workspace.yml"),
    `context_strategy: icm\nwork_type: ${workType}\nfeature: demo\nservices: api\nautonomous: "false"\nstarting_prompt: p\ngroup: "${group}"\n`,
  );
  withReporter(collectingReporter(), () =>
    strategyById("icm").init({
      workspaceRoot: root,
      workspaceName: "demo",
      repos: [["repo", "me/demo"]],
      task: "t",
      meta: { FEATURE: "demo", SERVICES: "api" },
      inputs: { work_type: workType, starting_prompt: "p", autonomous: "false", group },
      hasServiceMap: false,
      configOverride: null,
    }),
  );
  return root;
}

for (const workType of Object.keys(ICM_TEMPLATES))
  for (const group of ["", "SW-2"])
    test(`${workType}${group && " (grouped)"}: each contract states the long-output rule once, and an export drops it`, async () => {
      await withSandboxHome(async (home) => {
        const root = initWs(home, workType, group);
        const dirs = fs.readdirSync(path.join(root, "stages"));
        assert.equal(dirs.length, ICM_TEMPLATES[workType].length);
        for (const dir of dirs) {
          const text = fs.readFileSync(path.join(root, "stages", dir, "CONTEXT.md"), "utf8");
          assert.equal(text.match(/read back only/gi)?.length, 1, dir);
          assert.ok(text.includes(RULE), dir);
          assert.equal(text.includes(GROUP_RULE), !!group, dir);
        }
        const out = path.join(home, "out");
        withReporter(collectingReporter(), () => exportWorkflow(root, out));
        const exported = fs.readdirSync(path.join(out, "stages"));
        assert.equal(exported.length, dirs.length);
        for (const file of exported) {
          const text = fs.readFileSync(path.join(out, "stages", file), "utf8");
          assert.ok(!text.includes(RULE) && !text.includes(GROUP_RULE), file);
        }
      });
    });
