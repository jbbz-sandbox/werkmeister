// SW-1423: getWorkspaceStatuses names why Docker couldn't be read, so the pane and the MCP
// `status` tool can show the cause; the Docker-independent card fields still come back.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

import { useDockerEngine, withSandboxHome } from "./fixtures.mjs";

useDockerEngine();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "engine-error-"));
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.HOME);
process.env.WERKMEISTER_WORKSPACES_ROOT = path.join(tmp, "ws");
fs.mkdirSync(path.join(tmp, "ws", "alpha"), { recursive: true });
const sock = path.join(tmp, "docker.sock");
// Nothing listens yet, so the first read fails with ENOENT.
process.env.DOCKER_HOST = `unix://${sock}`;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { getWorkspaceStatuses } = await import("../dist/sandbox.js");

test("getWorkspaceStatuses names the cause when the daemon socket is missing", async () => {
  const r = await withSandboxHome(() => getWorkspaceStatuses());
  assert.match(String(r.engineError), /Can't reach the Docker engine: .*ENOENT/);
  assert.equal(r.infra.state, "unknown");
  assert.deepEqual(
    r.statuses.map((s) => [s.name, s.state, s.workspaceState.agent.id]),
    [["alpha", "unknown", "idle"]],
  );
});

test("getWorkspaceStatuses has no engineError when the Engine answers", async () => {
  const engine = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end("[]");
  });
  await new Promise((resolve) => engine.listen(sock, resolve));
  try {
    const r = await withSandboxHome(() => getWorkspaceStatuses());
    assert.equal(r.engineError, null);
    assert.equal(r.statuses[0].state, "down");
  } finally {
    engine.close();
  }
});
