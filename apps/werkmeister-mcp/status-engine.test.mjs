// SW-1423: when the Docker Engine client can't load or can't reach the daemon, the `status` tool
// returns a tool error naming the cause, instead of a snapshot with every workspace "unknown".

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { registerHooks } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  useDockerEngine,
  withSandboxHome,
} from "../../packages/werkmeister-core/test/fixtures.mjs";

useDockerEngine();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-status-engine-"));
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.HOME);
process.env.WERKMEISTER_WORKSPACES_ROOT = path.join(tmp, "ws");
fs.mkdirSync(path.join(tmp, "ws", "alpha"), { recursive: true });
// No socket here, so the connect fails with ENOENT.
process.env.DOCKER_HOST = `unix://${path.join(tmp, "docker.sock")}`;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { createServer } = await import("./dist/main.js");

async function callStatus() {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverSide);
  const client = new Client({ name: "status-engine.test", version: "0" });
  await client.connect(clientSide);
  // tools/list first, so the client checks the result against the strict outputSchema (SW-229).
  await client.listTools();
  return withSandboxHome(() => client.callTool({ name: "status", arguments: {} }));
}

// First: docker.ts keeps the client once one loads, so the loader case has to run before any load.
test("status is a tool error naming the cause when dockerode won't load", async () => {
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (/\/dockerode\/lib\/docker\.js$/.test(url)) {
        throw Object.assign(new Error("Cannot find module 'docker-modem'"), {
          code: "MODULE_NOT_FOUND",
        });
      }
      return nextLoad(url, context);
    },
  });
  try {
    const r = await callStatus();
    assert.equal(r.isError, true, JSON.stringify(r));
    assert.match(r.content[0].text, /Can't reach the Docker engine: .*docker-modem/);
  } finally {
    hooks.deregister();
  }
});

test("status is a tool error naming the cause when the daemon socket is missing", async () => {
  const r = await callStatus();
  assert.equal(r.isError, true, JSON.stringify(r));
  assert.match(r.content[0].text, /Can't reach the Docker engine: .*ENOENT/);
  // What `/api/tool` passes on, and VS Code's "Docker not responding" card reads.
  assert.equal(r.structuredContent.code, "DOCKER_UNREACHABLE");
  // The rows still come back (checked against the outputSchema after tools/list), agent state included.
  assert.deepEqual(
    r.structuredContent.statuses.map((s) => [s.name, s.state, s.workspaceState.agent.id]),
    [["alpha", "unknown", "idle"]],
  );
  assert.equal(r.structuredContent.infra.state, "unknown");
});
