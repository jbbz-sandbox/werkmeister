// SW-1568: the server lists the pane's form tool, and says so when nothing is there to answer it.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-form-home-"));
const { connectInMemoryClient, createServer } = await import("./dist/server.js");
const NAME = "workspaces_pane_fill_create_form";

test("the form tool is listed; with no pane to answer it, it says nothing was filled in", async () => {
  const client = await connectInMemoryClient(createServer(), "form-tool.test");
  const tool = (await client.listTools()).tools.find((t) => t.name === NAME);
  assert.deepEqual(tool.inputSchema.required, ["fields"]);
  for (const fields of [{}, { feature: "x", services: ["a", "b"] }]) {
    const r = await client.callTool({ name: NAME, arguments: { fields } });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /unavailable here: .*Nothing was filled in\.$/);
  }
});

test("a workspace token does not get it", async () => {
  const client = await connectInMemoryClient(createServer({ scoped: true }), "form-tool.test");
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes("status"));
  assert.ok(!names.includes(NAME));
});
