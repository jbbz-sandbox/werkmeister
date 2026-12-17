// SW-1479: exercise probes calling metricsTrends or workspace init in a bare temp HOME hit
// listWorkspaces' missing ~/workspace twice; werkmeister-core's validate text says to create it first.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const repo = new URL("../../../", import.meta.url);
const validate = parse(fs.readFileSync(new URL(".werkmeister/services.yaml", repo), "utf8"))
  .services["werkmeister-core"].validate;

test("core validate text has a workspace-reading probe create the temp HOME's workspaces root", () => {
  for (const part of [
    "(`metricsTrends`, `metricsReport`, `listWorkspaces`, `workspace init`) first creates `$HOME/workspace` under the temp HOME",
    "`paths.workspaces_root`",
    "`apps/werkmeister-mcp/tools.test.mjs`",
  ])
    assert.ok(validate.includes(part), `validate text names ${part}`);
  // The pattern the text points to is still there.
  const tools = fs.readFileSync(new URL("apps/werkmeister-mcp/tools.test.mjs", repo), "utf8");
  assert.match(tools, /workspaces_root: \$\{root\}/);
});
