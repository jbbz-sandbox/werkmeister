// SW-1507: workspace-prs reports a queued PR in its text and, through its schema, in its data.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prs-queued-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
process.env.WERKMEISTER_WORKSPACES_ROOT = path.join(tmp, "ws");
process.env.WERKMEISTER_GH_BIN = path.join(tmp, "gh");
const url = "https://github.com/o/app/pull/1";
fs.writeFileSync(
  process.env.WERKMEISTER_GH_BIN,
  `#!/bin/sh
case "$1" in
  pr) echo '[{"url":"${url}","state":"OPEN","title":"t"}]' ;;
  *) echo '{"data":{"p0":{"mergeQueueEntry":{"position":2}}}}' ;;
esac
`,
  { mode: 0o755 },
);
const dir = path.join(tmp, "ws", "alpha", "app");
execFileSync("git", ["init", "-q", "-b", "me/alpha", dir]);
const git = ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com"];
execFileSync("git", [...git, "commit", "-q", "--allow-empty", "-m", "x"]);

const { createServer } = await import("./dist/main.js");

test("workspace-prs: [QUEUED #2] and queuePosition", async () => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverSide);
  const client = new Client({ name: "queued.test", version: "0" });
  await client.connect(clientSide);
  // The client checks results against the schema only once it has listed the tools.
  await client.listTools();
  const r = await client.callTool({ name: "workspace-prs", arguments: {} });
  assert.equal(r.content[0].text, "alpha: app [QUEUED #2]");
  const [alpha] = r.structuredContent.workspaces;
  assert.equal(alpha.repos[0].queuePosition, 2);
  assert.equal(alpha.phaseDetail, "queued (#2)");
  await client.close();
});
