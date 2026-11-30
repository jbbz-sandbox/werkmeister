// SW-1035: a field added to WorkspaceStatus or workspaceState broke the MCP `status` tool's strict
// outputSchema twice; werkmeister-core's validate text names that schema so research finds it.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const repo = new URL("../../../", import.meta.url);
const validate = parse(fs.readFileSync(new URL(".werkmeister/services.yaml", repo), "utf8"))
  .services["werkmeister-core"].validate;

test("core validate text sends a new workspaceState field to the MCP status outputSchema", () => {
  assert.ok(
    validate.includes(
      "A field added to `WorkspaceStatus` or `workspaceState` also goes in the MCP `status` outputSchema in `apps/werkmeister-mcp/src/workspace_tools.ts`: that schema is strict, so the MCP tests fail on the extra property.",
    ),
  );
  const tools = fs.readFileSync(
    new URL("apps/werkmeister-mcp/src/workspace_tools.ts", repo),
    "utf8",
  );
  assert.match(tools, /workspaceState: z\.object\(/);
});
