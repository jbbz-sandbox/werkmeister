// SW-184: the HTTP server as the host daemon, over real HTTP. A per-workspace
// token narrows /mcp to its workspace's verbs and refuses any other workspace;
// /api/tool serves host thin clients on the machine token only; and
// /api/logs/stream follows a workspace's logs as SSE until the client goes away.
//
// Docker is a fake Engine on a unix socket holding one container for workspace
// `a`; WERKMEISTER_FIXTURE keeps the run off Caddy, telepresence and gh.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mintWorkspaceToken } from "werkmeister-core/workspace_token";

import {
  fetchFresh,
  pinWerkmeisterRoot,
  useDockerEngine,
  waitForListening,
} from "../../packages/werkmeister-core/test/fixtures.mjs";

useDockerEngine();
// The spawned server finds the built ui:// pages through this worktree's apps/cli.
pinWerkmeisterRoot();

/** One Engine multiplex frame: stream type, three zero bytes, big-endian length, payload. */
function frame(type, text) {
  const body = Buffer.from(text);
  const header = Buffer.alloc(8);
  header.writeUInt8(type, 0);
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

const CONTAINER = {
  Id: "werkmeister-a-api-1",
  Names: ["/werkmeister-a-api-1"],
  State: "running",
  Status: "Up 1 minute",
  Ports: [],
  Labels: {
    "com.docker.compose.project": "werkmeister-a",
    "com.docker.compose.service": "api",
    "com.docker.compose.container-number": "1",
  },
};

let openFollows = 0;
// SW-700: the next container listing answers this late, so a tool call outlasts undici's timeouts.
let slowListMs = 0;

function fakeDocker(socket) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url.replace(/^\/v[\d.]+/, ""), "http://x");
    const json = (body) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/_ping") return res.end("OK");
    if (url.pathname === "/containers/json") {
      const late = slowListMs;
      slowListMs = 0;
      if (late) await sleep(late);
      // dockerode sends a label filter as a list or as an object keyed by label.
      const filter = JSON.parse(url.searchParams.get("filters") ?? "{}").label ?? [];
      const labels = Array.isArray(filter) ? filter : Object.keys(filter);
      const project = labels.find((l) => l.startsWith("com.docker.compose.project="));
      return json(!project || project.endsWith("=werkmeister-a") ? [CONTAINER] : []);
    }
    if (/^\/containers\/[^/]+\/json$/.test(url.pathname)) {
      return json({ Config: { Tty: false }, State: { Status: "running", Health: null } });
    }
    if (/^\/containers\/[^/]+\/logs$/.test(url.pathname)) {
      res.writeHead(200, { "content-type": "application/vnd.docker.multiplexed-stream" });
      res.write(frame(1, "hello from a\n"));
      if (url.searchParams.get("follow") !== "true") return res.end();
      openFollows++;
      req.socket.once("close", () => openFollows--);
      return;
    }
    if (url.pathname === "/events") {
      res.writeHead(200).flushHeaders();
      return;
    }
    if (url.pathname === "/info") return json({});
    res.writeHead(404).end(JSON.stringify({ message: `no such object: ${url.pathname}` }));
  });
  return new Promise((resolve) => server.listen(socket, () => resolve(server)));
}

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-daemon-http-"));
const home = path.join(tmp, "home");
const root = path.join(tmp, "workspaces");
let base;
let machineToken;
let tokenA;
let docker;
let server;

before(async () => {
  const reg = path.join(tmp, "registry");
  fs.mkdirSync(home);
  fs.mkdirSync(reg);
  fs.writeFileSync(
    path.join(reg, "config.yaml"),
    `version: 1\npaths:\n  workspaces_root: ${root}\n`,
  );
  fs.writeFileSync(path.join(reg, "services.yaml"), "services: {}\n");
  fs.writeFileSync(
    path.join(reg, "ports.yaml"),
    "feature_slots:\n  count: 4\n  base_port: 11100\n  ports_per_slot: 20\n",
  );
  for (const name of ["a", "b"]) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
    fs.writeFileSync(path.join(root, name, ".env"), `FEATURE=${name}\n`);
  }
  // State follows WERKMEISTER_CONFIG_FILE (SW-622): mint beside the config the server reads.
  const prevConfig = process.env.WERKMEISTER_CONFIG_FILE;
  process.env.WERKMEISTER_CONFIG_FILE = path.join(reg, "config.yaml");
  tokenA = mintWorkspaceToken("a", path.join(root, "a"));
  if (prevConfig === undefined) delete process.env.WERKMEISTER_CONFIG_FILE;
  else process.env.WERKMEISTER_CONFIG_FILE = prevConfig;

  const socket = path.join(tmp, "docker.sock");
  docker = await fakeDocker(socket);
  const port = await freePort();
  // HOST unset: the default loopback bind (SW-680). The core container exports HOST=0.0.0.0.
  const { HOST: _bind, ...parentEnv } = process.env;
  server = spawn(process.execPath, ["dist/main.js"], {
    cwd: import.meta.dirname,
    env: {
      ...parentEnv,
      HOME: home,
      PORT: String(port),
      DOCKER_HOST: `unix://${socket}`,
      WERKMEISTER_CONFIG_FILE: path.join(reg, "config.yaml"),
      WERKMEISTER_FIXTURE: "1",
      WERKMEISTER_DAEMON_HEARTBEAT_MS: "200",
    },
  });
  await waitForListening(server);
  base = `http://127.0.0.1:${port}`;
  machineToken = fs.readFileSync(path.join(reg, "mcp-token"), "utf8").trim();
});

after(() => {
  server?.kill("SIGKILL");
  docker?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function mcp(token, headers = {}) {
  const client = new Client({ name: "daemon-http.test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      fetch: fetchFresh,
      requestInit: { headers: { Authorization: `Bearer ${token}`, ...headers } },
    }),
  );
  return client;
}

const apiTool = (token, name, args = {}, headers = {}) =>
  fetchFresh(`${base}/api/tool`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${token}`, ...headers },
    body: JSON.stringify({ name, arguments: args }),
  });

test("a workspace token lists only the workspace verbs", async () => {
  const client = await mcp(tokenA);
  try {
    const names = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(names.includes("up") && names.includes("status"));
    for (const hostWide of ["connect", "proxy-reload", "create-workspace", "clean"]) {
      assert.ok(!names.includes(hostWide), `${hostWide} listed for a workspace token`);
    }
  } finally {
    await client.close();
  }
});

test("a workspace token cannot act on another workspace", async () => {
  const client = await mcp(tokenA);
  try {
    const r = await client.callTool({ name: "stop", arguments: { workspace: "b" } });
    assert.ok(r.isError);
    assert.equal(r.structuredContent?.code, "SCOPE");
  } finally {
    await client.close();
  }
});

test("a workspace token's status shows its own workspace only", async () => {
  const client = await mcp(tokenA);
  try {
    // tools/list first: the SDK then validates the result against the output schema.
    await client.listTools();
    const r = await client.callTool({ name: "status", arguments: {} });
    assert.ok(!r.isError, JSON.stringify(r.content));
    assert.deepEqual(
      r.structuredContent.statuses.map((s) => s.name),
      ["a"],
    );
  } finally {
    await client.close();
  }
});

test("the UI capability the session proxy relays picks the inline-UI reply (SW-344)", async () => {
  const text = async (headers) => {
    const client = await mcp(machineToken, headers);
    try {
      return (await client.callTool({ name: "list-workspaces", arguments: {} })).content[0].text;
    } finally {
      await client.close();
    }
  };
  // Stateless /mcp never sees a client's initialize, so without the header it is the table.
  assert.match(await text({}), /\|/);
  assert.match(
    await text({ "x-werkmeister-client-ui": "text/html;profile=mcp-app" }),
    /^\d+ workspace\(s\) in /,
  );
});

test("a connected MCP client holds nothing open, so the build-restart guard can go idle (SW-344)", async () => {
  const client = await mcp(machineToken);
  try {
    await client.listTools();
    await sleep(300);
    const res = await fetchFresh(`${base}/api/status`, {
      headers: { Authorization: `Bearer ${machineToken}` },
    });
    const status = await res.json();
    assert.equal(status.inFlight, 0);
    assert.equal(status.receivingEvents, false, "no github_ingest block here (SW-1593)");
  } finally {
    await client.close();
  }
});

test("/api/tool answers the machine token with structuredContent and text", async () => {
  const res = await apiTool(machineToken, "status");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.structuredContent.statuses.map((s) => s.name).sort(), ["a", "b"]);
  assert.match(body.text, /infra:/);
});

test("/api/tool refuses a workspace token, an unknown token and any Origin", async () => {
  assert.equal((await apiTool(tokenA, "status")).status, 403);
  assert.equal((await apiTool("f".repeat(64), "status")).status, 401);
  assert.equal(
    (await apiTool(machineToken, "status", {}, { Origin: "http://evil.example" })).status,
    403,
  );
});

// SW-680: SW-631 refuses a tokenless request on every bind; this pins it on the running server.
test("a request with no Authorization gets 401 on the loopback bind, /api/tool and /mcp", async () => {
  for (const route of ["/api/tool", "/mcp"]) {
    const res = await fetchFresh(`${base}${route}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ name: "status", arguments: {} }),
    });
    assert.equal(res.status, 401, `${route} answered ${res.status}`);
  }
});

test("/api/tool reports a tool error as 400 with its code", async () => {
  // `b` holds no containers in the fake Engine.
  const res = await apiTool(machineToken, "stop", { workspace: "b" });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "NOT_RUNNING");
});

// SW-700: undici, behind Node's fetch, fails a response with no headers after 300 s
// (headersTimeout) and a body that goes 300 s without a byte (bodyTimeout); AbortSignal
// can't extend either. Shrink both on Node's own global Agent to reach them quickly: to 3 s, not 1, since
// a loaded host can stall either event loop past 1 s and drop a live stream (SW-1191). Delays sit past it.
const DISPATCHER = Symbol.for("undici.globalDispatcher.1");
const UNDICI_MS = 3000;
async function withUndiciTimeouts(ms, fn) {
  await fetchFresh(`${base}/api/status`); // makes undici create its global Agent
  const prev = globalThis[DISPATCHER];
  assert.equal(prev?.constructor.name, "Agent");
  globalThis[DISPATCHER] = new prev.constructor({ headersTimeout: ms, bodyTimeout: ms });
  try {
    return await fn();
  } finally {
    await globalThis[DISPATCHER].close();
    globalThis[DISPATCHER] = prev;
  }
}

async function daemonClient() {
  process.env.WERKMEISTER_HOST = base;
  return import("werkmeister-core/daemon_client");
}

test("a daemon call slower than undici's header and body timeouts still answers (SW-700)", async () => {
  const { callTool } = await daemonClient();
  slowListMs = UNDICI_MS + 2500;
  const r = await withUndiciTimeouts(UNDICI_MS, () =>
    callTool("status", {}, { token: machineToken }),
  );
  assert.deepEqual(r.data.statuses.map((s) => s.name).sort(), ["a", "b"]);
});

test("a daemon call that outlasts timeoutMs is still DaemonTimeout (SW-700)", async () => {
  const { callTool, DaemonTimeout } = await daemonClient();
  // undici's timers tick coarsely (~1 s), so timeoutMs sits well past its timeouts.
  slowListMs = UNDICI_MS + 5000;
  const t0 = Date.now();
  await withUndiciTimeouts(UNDICI_MS, () =>
    assert.rejects(
      callTool("status", {}, { token: machineToken, timeoutMs: UNDICI_MS + 3000 }),
      (e) => {
        assert.ok(e instanceof DaemonTimeout, e.message);
        assert.match(e.message, /TimeoutError/);
        return true;
      },
    ),
  );
  assert.ok(Date.now() - t0 >= UNDICI_MS + 3000, "gave up before timeoutMs");
  await sleep(2500); // let the daemon finish the call the client left
});

// SW-722: the session proxy reaches /mcp through the same global fetch. A tool call quiet past
// bodyTimeout answers only if the SSE stream sends keep-alive comments faster than that.
test("an /mcp tool call slower than undici's body timeout still answers (SW-722)", async () => {
  slowListMs = UNDICI_MS + 2500;
  const r = await withUndiciTimeouts(UNDICI_MS, async () => {
    const client = await mcp(machineToken);
    try {
      return await client.callTool({ name: "status", arguments: {} }, undefined, {
        timeout: 30_000,
      });
    } finally {
      await client.close();
    }
  });
  assert.ok(!r.isError, JSON.stringify(r.content));
});

test("a tool error through the daemon client keeps its code (SW-700)", async () => {
  const { callTool } = await daemonClient();
  await assert.rejects(callTool("stop", { workspace: "b" }, { token: machineToken }), {
    name: "SandboxError",
    code: "NOT_RUNNING",
  });
});

test("/api/logs/stream sends SSE chunks and closes the follow when the client leaves", async () => {
  const abort = new AbortController();
  const res = await fetchFresh(`${base}/api/logs/stream?feature=a`, {
    headers: { Authorization: `Bearer ${machineToken}` },
    signal: abort.signal,
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const decoder = new TextDecoder();
  let text = "";
  for await (const bytes of res.body) {
    text += decoder.decode(bytes, { stream: true });
    if (text.includes("hello from a")) break;
  }
  assert.match(text, /^data: ".*hello from a.*"$/m);
  assert.equal(openFollows, 1);
  abort.abort();
  for (let i = 0; openFollows > 0 && i < 100; i++) await sleep(20);
  assert.equal(openFollows, 0, "the daemon kept following after the client left");
});

test("/api/logs/stream refuses another workspace on a workspace token", async () => {
  const res = await fetchFresh(`${base}/api/logs/stream?feature=b`, {
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(res.status, 403);
});

// SW-185: the daemon owns slot leases and the waiting queue. Its store is the
// registry home's scheduler/ files; a client asks over /api/tool.
const leasesFile = () =>
  JSON.parse(fs.readFileSync(path.join(tmp, "registry", "scheduler", "leases.json"), "utf8"));

const scheduler = async (args) => {
  const res = await apiTool(machineToken, "scheduler", args);
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()).structuredContent.value;
};

test("the scheduler tool leases, reads and releases a slot, on /api/tool only", async () => {
  const ws = path.join(root, "a");
  const slot = await scheduler({ op: "allocate", feature: "lease-me", workspace: ws });
  assert.ok(Number.isInteger(slot));
  assert.deepEqual(await scheduler({ op: "lease", feature: "lease-me" }), { slot, workspace: ws });
  assert.equal(leasesFile()["lease-me"].slot, slot);
  assert.deepEqual(await scheduler({ op: "queue" }), []);
  await scheduler({ op: "release", feature: "lease-me" });
  assert.equal(await scheduler({ op: "lease", feature: "lease-me" }), null);

  const client = await mcp(machineToken);
  try {
    const names = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(!names.includes("scheduler"), "agents never see the scheduler's internal ops");
  } finally {
    await client.close();
  }
});

/** allocateSlot in a fresh client process whose own registry home is *clientHome*. */
function clientAllocate(feature, workspace, { host, clientHome }) {
  // The client reads the daemon token from its own state home (SW-622): same machine, same token.
  // Once per home: a second copy truncates it while a client started first reads it (SW-1275).
  const token = path.join(clientHome, "mcp-token");
  if (!fs.existsSync(token)) fs.copyFileSync(path.join(tmp, "registry", "mcp-token"), token);
  const script = `
    import { ttyReporter, withReporter } from "werkmeister-core/reporter";
    import { allocateSlot } from "werkmeister-core/slots";
    const slot = await withReporter(ttyReporter, () =>
      allocateSlot(${JSON.stringify(feature)}, null, ${JSON.stringify(workspace)}));
    console.log("SLOT=" + slot);`;
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ["--input-type=module", "-e", script], {
      cwd: import.meta.dirname,
      env: {
        ...process.env,
        HOME: home,
        DOCKER_HOST: `unix://${path.join(tmp, "docker.sock")}`,
        WERKMEISTER_HOST: host,
        WERKMEISTER_CONFIG_FILE: path.join(clientHome, "config.yaml"),
      },
    });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    c.on("exit", (code) =>
      code === 0 ? resolve(out) : reject(new Error(`client exited ${code}:\n${out}`)),
    );
  });
}

const slotOf = (out) => Number(/SLOT=(\d+)/.exec(out)?.[1]);

test("two clients allocating at once go through the daemon and get distinct slots", async () => {
  const clientHome = fs.mkdtempSync(path.join(tmp, "client-"));
  const outs = await Promise.all([
    clientAllocate("c1", path.join(root, "a"), { host: base, clientHome }),
    clientAllocate("c2", path.join(root, "b"), { host: base, clientHome }),
  ]);
  const slots = outs.map(slotOf);
  assert.equal(new Set(slots).size, 2, `both got ${slots}`);
  // In the daemon's store, not the client's own home.
  assert.deepEqual([leasesFile().c1.slot, leasesFile().c2.slot].sort(), [...slots].sort());
  assert.equal(fs.existsSync(path.join(clientHome, "scheduler")), false);
  await scheduler({ op: "release", feature: "c1" });
  await scheduler({ op: "release", feature: "c2" });
});

test("with the daemon down a client warns and schedules in its own process (D1 fallback)", async () => {
  const clientHome = fs.mkdtempSync(path.join(tmp, "client-"));
  fs.writeFileSync(path.join(clientHome, "config.yaml"), "version: 1\n");
  for (const f of ["ports.yaml", "services.yaml"]) {
    fs.copyFileSync(path.join(tmp, "registry", f), path.join(clientHome, f));
  }
  const out = await clientAllocate("solo", path.join(root, "a"), {
    host: "http://127.0.0.1:9",
    clientHome,
  });
  assert.match(out, /daemon not reachable.*Scheduling in this process instead/);
  const local = JSON.parse(
    fs.readFileSync(path.join(clientHome, "scheduler", "leases.json"), "utf8"),
  );
  assert.equal(local.solo.slot, slotOf(out));
});

test("grant-later answers at once with the queue length and drains it in the daemon (D3)", async () => {
  assert.equal(await scheduler({ op: "grant-later" }), 0);
  // A waiter with no lease: the background grant drops it rather than starting it.
  fs.writeFileSync(path.join(tmp, "registry", "scheduler", "queue.json"), '["orphan"]');
  assert.equal(await scheduler({ op: "grant-later" }), 1);
  for (let i = 0; (await scheduler({ op: "queue" })).length; i++) {
    assert.ok(i < 50, "the background grant never drained the queue");
    await sleep(100);
  }
});

// ACP activity (spike): the relay posts, the stream pushes; a workspace token is held to its own.
const acpLine = (over = {}) => ({
  workspace: "a",
  sessionId: "acp-s1",
  kind: "tool",
  text: "Edit src/a.ts",
  at: 1,
  ...over,
});

function postAcp(token, events) {
  return fetchFresh(`${base}/api/acp/events`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ events }),
  });
}

/** Reads the ACP stream until *count* activities arrived, then hangs up. */
async function readAcp(token, count, whileOpen = async () => {}) {
  const abort = new AbortController();
  const res = await fetchFresh(`${base}/api/acp/stream`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: abort.signal,
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const got = [];
  const decoder = new TextDecoder();
  let buffer = "";
  const reading = (async () => {
    for await (const bytes of res.body) {
      buffer += decoder.decode(bytes, { stream: true });
      for (const m of buffer.matchAll(/^data: (.*)$/gm)) got.push(JSON.parse(m[1]));
      buffer = buffer.slice(buffer.lastIndexOf("\n\n") + 2);
      if (got.length >= count) return;
    }
  })();
  await whileOpen();
  await Promise.race([reading, sleep(3000)]);
  abort.abort();
  return got;
}

test("/api/acp/stream sends the snapshot, then each line the relay posts", async () => {
  assert.equal((await postAcp(machineToken, [acpLine()])).status, 204);
  const got = await readAcp(machineToken, 2, async () => {
    await sleep(50);
    await postAcp(machineToken, [
      acpLine({ kind: "needs-you", text: "Needs you: Run tests", at: 2 }),
    ]);
  });
  assert.deepEqual(
    got.map((a) => a.text),
    ["Edit src/a.ts", "Needs you: Run tests"],
  );
});

test("/api/acp a workspace token posts and sees only its own workspace", async () => {
  await postAcp(tokenA, [
    acpLine({ workspace: "b", sessionId: "acp-b", text: "sneaky" }),
    acpLine({ sessionId: "acp-a2", text: "mine", at: 3 }),
  ]);
  await postAcp(machineToken, [
    acpLine({ workspace: "b", sessionId: "acp-b2", text: "theirs", at: 4 }),
  ]);
  const got = await readAcp(tokenA, 99);
  assert.ok(got.length > 0);
  assert.ok(
    got.every((a) => a.workspace === "a"),
    JSON.stringify(got),
  );
  assert.ok(got.some((a) => a.text === "mine"));
  const all = await readAcp(machineToken, 99);
  assert.ok(!all.some((a) => a.text === "sneaky"));
  assert.ok(all.some((a) => a.text === "theirs"));
});

test("/api/acp refuses a request with no token", async () => {
  assert.equal((await postAcp("nope", [acpLine()])).status, 401);
});

/** The first event of `GET /api/events/stream`, then hangs up. */
async function firstEvent(token) {
  const abort = new AbortController();
  const res = await fetchFresh(`${base}/api/events/stream`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: abort.signal,
  });
  if (res.status !== 200) return { status: res.status };
  let buffer = "";
  const timer = setTimeout(() => abort.abort(), 10_000);
  try {
    for await (const bytes of res.body) {
      buffer += Buffer.from(bytes).toString();
      // `m`: a keep-alive comment can come before the snapshot.
      const m = /^event: (.*)\ndata: (.*)\n\n/m.exec(buffer);
      if (m) return { status: 200, name: m[1], data: JSON.parse(m[2]) };
    }
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

test("/api/events/stream opens with a snapshot, and a workspace token sees only its own channel", async () => {
  assert.equal((await firstEvent("nope")).status, 401);
  const all = await firstEvent(machineToken);
  assert.equal(all.name, "snapshot");
  assert.ok(Array.isArray(all.data));
  const own = await firstEvent(tokenA);
  assert.equal(own.name, "snapshot");
  assert.ok(
    own.data.every((e) => e.channel === "workspace:/a"),
    JSON.stringify(own.data),
  );
});

// Last: it ends the daemon the tests above share.
test("SIGTERM ends the daemon with every stream open", async () => {
  const open = [];
  for (const route of ["/api/events/stream", "/api/acp/stream", "/api/logs/stream?feature=a"]) {
    const res = await fetchFresh(`${base}${route}`, {
      headers: { Authorization: `Bearer ${machineToken}` },
    });
    assert.equal(res.status, 200, route);
    open.push(res);
  }
  const exited = new Promise((r) => server.once("exit", r));
  server.kill("SIGTERM");
  const late = sleep(5000, "still running", { ref: false });
  assert.equal(await Promise.race([exited, late]), 0);
  for (const res of open) await res.body.cancel().catch(() => {});
});
