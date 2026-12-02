// SW-344: the stdio proxy (`dist/proxy.js`) against a fake daemon. It forwards calls with
// the machine token and the session's workspace, launcher and UI capability as headers;
// turns a changed X-Werkmeister-Build into tools/list_changed; rides out a daemon restart;
// and names the start command when the daemon stays down.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";

const PROXY = path.join(import.meta.dirname, "dist", "proxy.js");
const UI_MIME = "text/html;profile=mcp-app";
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "proxy-test-")));
const wsDir = path.join(tmp, "ws-a");
fs.mkdirSync(path.join(wsDir, ".werkmeister"), { recursive: true });
fs.writeFileSync(path.join(wsDir, ".werkmeister", "workspace.yml"), "feature: a\n");
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A daemon stand-in: stateless /mcp with one `echo` tool that returns the headers it saw. */
function fakeDaemon() {
  const daemon = {
    build: "1.0.0 @ t1",
    server: null,
    port: 0,
    slowStarted: false,
    slowAborted: false,
  };
  const handler = async (req, res) => {
    res.setHeader("x-werkmeister-build", daemon.build);
    if (req.url === "/api/status") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ pid: process.pid, loaded: daemon.build }));
      return;
    }
    const mcp = new McpServer({ name: "fake-daemon", version: "0" });
    mcp.registerTool("echo", { inputSchema: {} }, async (_args, extra) => ({
      content: [{ type: "text", text: JSON.stringify(extra.requestInfo?.headers ?? {}) }],
    }));
    mcp.registerTool("slow", { inputSchema: {} }, async (_args, extra) => {
      daemon.slowStarted = true;
      await new Promise((resolve) => {
        extra.signal.addEventListener("abort", resolve);
        setTimeout(resolve, 10_000).unref();
      });
      if (extra.signal.aborted) daemon.slowAborted = true;
      return { content: [] };
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      transport.close().catch(() => {});
      mcp.close().catch(() => {});
    });
    let body = "";
    for await (const chunk of req) body += chunk;
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
  };
  daemon.listen = (port = 0) =>
    new Promise((resolve) => {
      daemon.server = http.createServer(handler);
      daemon.server.listen(port, "127.0.0.1", () => {
        daemon.port = daemon.server.address().port;
        resolve();
      });
    });
  daemon.close = () =>
    new Promise((resolve) => {
      daemon.server.closeAllConnections();
      daemon.server.close(() => resolve());
    });
  return daemon;
}

// SW-1387: a freed listen(0) port is ephemeral, so another test's server can bind it and answer the proxy.
// This band is below every OS's ephemeral range and k8s NodePorts (as fixture_workspace.ts's, SW-899),
// so only an explicit bind of the same number could take it; fetch refuses port 1 outright (SW-743).
async function bandPort() {
  const range = "/proc/sys/net/ipv4/ip_local_port_range";
  const low = fs.existsSync(range) ? Number(fs.readFileSync(range, "utf8").split(/\s+/)[0]) : 32768;
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 9000);
    assert.ok(port < low, `port ${port} is inside this host's ephemeral range`);
    const s = net.createServer();
    const ok = await new Promise((resolve) => {
      s.once("error", () => resolve(false));
      s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
    });
    if (ok) return port;
  }
}

// A starved proxy start outran the SDK's implicit 60 s request timeout (-32001) under host load (SW-567).
class PatientClient extends Client {
  request(req, schema, options) {
    return super.request(req, schema, { timeout: 180_000, ...options });
  }
}

async function startProxy(t, port, { cwd = wsDir, env = {}, capabilities = {} } = {}) {
  const client = new PatientClient({ name: "proxy.test", version: "0" }, { capabilities });
  const listChanged = [];
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    listChanged.push(Date.now());
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [PROXY],
      cwd,
      stderr: "ignore",
      env: {
        PATH: process.env.PATH,
        HOME: tmp,
        WERKMEISTER_MCP_PORT: String(port),
        WERKMEISTER_MCP_TOKEN: "tok",
        CLAUDE_CODE_ENTRYPOINT: "claude-vscode",
        ...env,
      },
    }),
  );
  t.after(() => client.close());
  return { client, listChanged };
}

const echoHeaders = async (client) =>
  JSON.parse((await client.callTool({ name: "echo", arguments: {} })).content[0].text);

async function until(cond, ms = 5000) {
  for (const end = Date.now() + ms; !cond(); ) {
    assert.ok(Date.now() < end, "timed out");
    await sleep(50);
  }
}

// SW-999: the SDK's close() ends stdin, waits a fixed 2 s, then sends SIGTERM, so under host load a
// slow exit read as a signalled one. End stdin here and wait for the exit itself; a stopped proxy
// stands in for a starved one, and only a proxy that never exits fails.
test("the proxy exits by itself when the client closes its stdin, starved or not", async (t) => {
  const daemon = fakeDaemon();
  await daemon.listen();
  t.after(() => daemon.close());
  const { client } = await startProxy(t, daemon.port);
  await client.listTools();
  // The SDK keeps the child private.
  const child = client.transport._process;
  child.kill("SIGSTOP");
  setTimeout(() => child.kill("SIGCONT"), 3000).unref();
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.stdin.end();
  await Promise.race([
    exited,
    sleep(60_000, undefined, { ref: false }).then(() => assert.fail("the proxy never exited")),
  ]);
  assert.equal(child.signalCode, null, "the proxy had to be signalled");
  assert.equal(child.exitCode, 0);
});

test("forwards list and call with the token, workspace and launcher", async (t) => {
  const daemon = fakeDaemon();
  await daemon.listen();
  t.after(() => daemon.close());
  const { client } = await startProxy(t, daemon.port);

  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((x) => x.name),
    ["echo", "slow"],
  );
  const seen = await echoHeaders(client);
  assert.equal(seen.authorization, "Bearer tok");
  assert.equal(seen["x-werkmeister-feature"], "ws-a");
  assert.equal(seen["x-werkmeister-launcher"], "vscode");
  assert.equal(seen["x-werkmeister-client-ui"], undefined);
});

test("a changed build header on a response sends tools/list_changed", async (t) => {
  const daemon = fakeDaemon();
  await daemon.listen();
  t.after(() => daemon.close());
  const { client, listChanged } = await startProxy(t, daemon.port);

  await echoHeaders(client);
  assert.equal(listChanged.length, 0);
  daemon.build = "1.0.0 @ t2";
  await echoHeaders(client);
  await until(() => listChanged.length === 1);
});

test("an idle session hears of a rebuild through the status poll", async (t) => {
  const daemon = fakeDaemon();
  await daemon.listen();
  t.after(() => daemon.close());
  const { client, listChanged } = await startProxy(t, daemon.port, {
    env: { WERKMEISTER_PROXY_POLL_MS: "100" },
  });

  await client.listTools();
  daemon.build = "1.0.0 @ t2";
  await until(() => listChanged.length >= 1);
});

test("daemon down: the call fails with the command that starts it", async (t) => {
  const port = await bandPort();
  const { client } = await startProxy(t, port, { env: { WERKMEISTER_PROXY_RETRY_MS: "1000" } });

  const result = await client.callTool({ name: "echo", arguments: {} });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /werkmeister infra connect/);
});

test("a call made while the daemon restarts waits for it", async (t) => {
  const daemon = fakeDaemon();
  await daemon.listen(await bandPort());
  const { client } = await startProxy(t, daemon.port);
  await client.listTools();

  const port = daemon.port;
  await daemon.close();
  const call = echoHeaders(client);
  await sleep(300);
  await daemon.listen(port);
  t.after(() => daemon.close());
  assert.equal((await call).authorization, "Bearer tok");
});

test("relays the client's UI capability", async (t) => {
  const daemon = fakeDaemon();
  await daemon.listen();
  t.after(() => daemon.close());
  const { client } = await startProxy(t, daemon.port, {
    capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [UI_MIME] } } },
  });

  assert.equal((await echoHeaders(client))["x-werkmeister-client-ui"], UI_MIME);
});

test("outside a workspace no feature header is sent", async (t) => {
  const daemon = fakeDaemon();
  await daemon.listen();
  t.after(() => daemon.close());
  const { client } = await startProxy(t, daemon.port, {
    cwd: tmp,
    env: { WERKMEISTER_LAUNCHER: "terminal" },
  });

  const seen = await echoHeaders(client);
  assert.equal(seen["x-werkmeister-feature"], undefined);
  assert.equal(seen["x-werkmeister-launcher"], "terminal");
});

test("cancelling a call in the session aborts it in the daemon", async (t) => {
  const daemon = fakeDaemon();
  await daemon.listen();
  t.after(() => daemon.close());
  const { client } = await startProxy(t, daemon.port);

  const abort = new AbortController();
  const call = client.callTool({ name: "slow", arguments: {} }, undefined, {
    signal: abort.signal,
  });
  // Cancel only once the call is in the daemon: a fixed sleep lost that race under load.
  await until(() => daemon.slowStarted);
  abort.abort();
  await assert.rejects(call);
  await until(() => daemon.slowAborted);
});
