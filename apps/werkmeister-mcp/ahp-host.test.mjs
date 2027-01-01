// SW-1645: the read-only AHP host at /ahp, on the built daemon and over real WebSockets: who gets in,
// what each token sees, a live turn through the real relay, and input that must not end the daemon.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { chatReducer, SessionStatus, sessionReducer } from "@microsoft/agent-host-protocol";
import { AhpClient } from "@microsoft/agent-host-protocol/client";
import { WebSocketTransport } from "@microsoft/agent-host-protocol/ws";
import { runAcpRelay } from "werkmeister-core/acp_relay";
import { acpActivitySender } from "werkmeister-core/daemon_client";
import {
  mintAhpToken,
  mintWorkspaceToken,
  revokeWorkspaceToken,
} from "werkmeister-core/workspace_token";
import WebSocket from "ws";

import { fetchFresh, waitForListening } from "../../packages/werkmeister-core/test/fixtures.mjs";

const ROOT = "ahp-root://";
const VSCODE = "vscode-file://vscode-app";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-ahp-host-"));
const home = path.join(tmp, "home");
const root = path.join(tmp, "workspaces");
const reg = path.join(tmp, "registry");
const tokens = {};
let port;
let server;
let daemonOutput = "";

/** Runs *fn* with the daemon's state folder as this process's own. */
function inState(fn) {
  const saved = process.env.WERKMEISTER_CONFIG_FILE;
  process.env.WERKMEISTER_CONFIG_FILE = path.join(reg, "config.yaml");
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.WERKMEISTER_CONFIG_FILE;
    else process.env.WERKMEISTER_CONFIG_FILE = saved;
  }
}

before(async () => {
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
  for (const name of ["a", "b", "gone"]) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
    fs.writeFileSync(path.join(root, name, ".env"), `FEATURE=${name}\n`);
    tokens[name] = inState(() => mintWorkspaceToken(name, path.join(root, name)));
  }
  tokens.ahp = inState(() => mintAhpToken());

  port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  const { HOST: _bind, ...parentEnv } = process.env;
  server = spawn(process.execPath, ["dist/main.js"], {
    cwd: import.meta.dirname,
    env: {
      ...parentEnv,
      HOME: home,
      PORT: String(port),
      DOCKER_HOST: `unix://${path.join(tmp, "no-docker.sock")}`,
      WERKMEISTER_CONFIG_FILE: path.join(reg, "config.yaml"),
      WERKMEISTER_FIXTURE: "1",
      WERKMEISTER_DAEMON_HEARTBEAT_MS: "200",
      WERKMEISTER_DAEMON_ACP_BACKLOG: "1000000",
    },
  });
  for (const out of [server.stdout, server.stderr])
    out.on("data", (d) => {
      daemonOutput += d;
    });
  await waitForListening(server);
  tokens.machine = fs.readFileSync(path.join(reg, "mcp-token"), "utf8").trim();
});

after(() => {
  server?.kill("SIGKILL");
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function until(what, fn, ms = 10_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await sleep(20);
  }
}

/** 101 when the WebSocket opens, else the HTTP status that refused it. */
function upgradeStatus(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${url}`, { headers, handshakeTimeout: 5000 });
    ws.on("open", () => {
      ws.terminate();
      resolve(101);
    });
    ws.on("unexpected-response", (_req, res) => {
      resolve(res.statusCode);
      ws.terminate();
    });
    ws.on("error", reject);
  });
}

/** A plain JSON-RPC connection that keeps everything it is sent. */
async function connect(token = tokens.ahp) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ahp`, {
    headers: { Authorization: `Bearer ${token}` },
    handshakeTimeout: 5000,
  });
  const got = [];
  let closed = false;
  ws.on("message", (d) => got.push(JSON.parse(String(d))));
  ws.on("close", () => {
    closed = true;
  });
  await new Promise((resolve, reject) => ws.once("open", resolve).once("error", reject));
  ws.on("error", () => {});
  let nextId = 0;
  const client = {
    ws,
    got,
    isClosed: () => closed,
    raw: (text) => ws.send(text),
    notify: (method, params) => ws.send(JSON.stringify({ jsonrpc: "2.0", method, params })),
    async request(method, params) {
      const id = ++nextId;
      ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      const reply = await until(`an answer to ${method}`, () => got.find((m) => m.id === id));
      if (reply.error) throw Object.assign(new Error(reply.error.message), reply.error);
      return reply.result;
    },
    hello: (...initialSubscriptions) =>
      client.request("initialize", {
        channel: ROOT,
        clientId: "test",
        protocolVersions: ["1.0.0"],
        initialSubscriptions,
      }),
    list: async () => (await client.request("listSessions", { channel: ROOT })).items,
    titled: async (title) => (await client.list()).find((s) => s.title === title),
    snapshot: async (channel) => (await client.request("subscribe", { channel })).snapshot,
    /** *snapshot* with every action sent since folded in. */
    fold: (snapshot, reducer = chatReducer) =>
      got
        .filter(
          (m) =>
            m.method === "action" &&
            m.params.channel === snapshot.resource &&
            m.params.serverSeq > snapshot.fromSeq &&
            !m.params.rejectionReason,
        )
        .reduce((state, m) => reducer(state, m.params.action), snapshot.state),
  };
  return client;
}

const said = (over = {}) => ({
  workspace: "a",
  sessionId: "s",
  id: "p1",
  at: 1000,
  type: "message",
  role: "user",
  text: "hello",
  ...over,
});
const end = (over = {}) => ({
  ...said({ id: "e1", type: "turn-end", reason: "finished", ...over }),
  role: undefined,
  text: undefined,
});
const tool = (over = {}) => ({
  ...said({ id: "t1", type: "tool", title: "Run tests", status: "pending", ...over }),
  role: undefined,
  text: undefined,
});

async function post(entries, events = []) {
  const res = await fetchFresh(`http://127.0.0.1:${port}/api/acp/events`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tokens.machine}`, "Content-Type": "application/json" },
    body: JSON.stringify({ entries, events }),
  });
  assert.equal(res.status, 204);
}
/** As it crosses the wire: keys that are undefined go. */
const plain = (value) => JSON.parse(JSON.stringify(value));

test("AhpClient lists the sessions and follows a live turn to its end", {
  timeout: 60_000,
}, async () => {
  const agent = path.join(tmp, "agent.mjs");
  fs.writeFileSync(
    agent,
    `import * as readline from "node:readline";
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const update = (u) => out({ method: "session/update", params: { sessionId: "live", update: u } });
let asked;
for await (const line of readline.createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  if (m.method === "session/new") out({ id: m.id, result: { sessionId: "live" } });
  if (m.method === "session/prompt") {
    asked = m.id;
    update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Terminal", status: "pending" });
  }
  if (m.method === "x/go") {
    update({ sessionUpdate: "tool_call_update", toolCallId: "t1", title: "npm test" });
    out({ id: 77, method: "session/request_permission", params: { sessionId: "live", toolCall: { toolCallId: "t1", title: "npm test" }, options: [{ optionId: "y", name: "Yes", kind: "allow_once" }] } });
  }
  if (m.id === 77) {
    update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
    for (const text of ["All ", "tests ", "pass"])
      update({ sessionUpdate: "agent_message_chunk", messageId: "r1", content: { type: "text", text } });
    out({ id: asked, result: { stopReason: "end_turn" } });
  }
}
`,
  );
  const client = new AhpClient(
    await WebSocketTransport.connect(`ws://127.0.0.1:${port}/ahp?tkn=${tokens.ahp}`),
  );
  client.connect();
  const seen = [];
  void (async () => {
    for await (const e of client.events()) seen.push(e);
  })();
  const hello = await client.initialize({
    clientId: "sdk",
    protocolVersions: ["1.0.0"],
    initialSubscriptions: [ROOT],
  });
  assert.equal(hello.snapshots[0].state.agents[0].displayName, "Werkmeister");

  const saved = process.env.WERKMEISTER_HOST;
  process.env.WERKMEISTER_HOST = `http://127.0.0.1:${port}`;
  const input = new PassThrough();
  try {
    const sender = acpActivitySender({ token: tokens.a });
    const output = new PassThrough();
    let written = "";
    output.on("data", (d) => {
      written += d;
    });
    const relayed = runAcpRelay({
      command: process.execPath,
      args: [agent],
      cwd: tmp,
      input,
      output,
      workspaceOf: () => "a",
      emit: sender.send,
      emitEntry: sender.sendEntry,
    });
    const say = (m) => input.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
    say({ id: 1, method: "session/new", params: { cwd: tmp, mcpServers: [] } });
    say({
      id: 2,
      method: "session/prompt",
      params: { sessionId: "live", prompt: [{ type: "text", text: "Run the tests" }] },
    });
    const added = await until("the session is added", () =>
      seen.find((e) => e.event.type === "sessionAdded"),
    );
    const { summary } = added.event.params;
    assert.equal(summary.title, "a · Run the tests");
    assert.equal(summary.status, SessionStatus.InProgress);
    const { result } = await client.subscribe(summary.defaultChat);
    const { snapshot } = result;
    assert.equal(snapshot.state.activeTurn.message.text, "Run the tests");

    const statuses = () =>
      seen
        .filter((e) => e.event.type === "sessionSummaryChanged")
        .map((e) => e.event.params.changes.status)
        .filter(Boolean);
    say({ id: 3, method: "x/go", params: {} });
    await until("the agent asks", () => written.includes("session/request_permission"));
    await until("the list says input is needed", () =>
      statuses().includes(SessionStatus.InputNeeded),
    );
    say({ id: 77, result: { outcome: { outcome: "selected", optionId: "y" } } });
    await until("the list says idle", () => statuses().at(-1) === SessionStatus.Idle);
    input.end();
    assert.equal(await relayed, 0);
    await sender.flush();

    const live = seen
      .filter((e) => e.channel === summary.defaultChat && e.event.type === "action")
      .map((e) => e.event.params)
      .filter((p) => p.serverSeq > snapshot.fromSeq)
      .reduce((state, p) => chatReducer(state, p.action), snapshot.state);
    const other = await connect();
    await other.hello();
    const fresh = await other.snapshot(summary.defaultChat);
    other.ws.close();
    assert.deepEqual(plain(live), plain(fresh.state));

    // With no reader left the chat is dropped, so the next reader's is built from the hub's history.
    await client.unsubscribe(summary.defaultChat);
    const late = await connect();
    await late.hello();
    const rebuilt = await late.snapshot(summary.defaultChat);
    late.ws.close();
    const expected = plain(live);
    // The history keeps only a tool's latest title; live, it was first shown as "Terminal".
    expected.turns[0].responseParts[0].toolCall.displayName = "npm test";
    assert.deepEqual(plain(rebuilt.state), expected);

    const [turn] = live.turns;
    assert.equal(live.turns.length, 1);
    assert.equal(live.activeTurn, undefined);
    assert.deepEqual(
      turn.responseParts.map((p) => p.content ?? p.toolCall?.status ?? p.response),
      ["completed", "accept", "All tests pass"],
    );
  } finally {
    input.end();
    if (saved === undefined) delete process.env.WERKMEISTER_HOST;
    else process.env.WERKMEISTER_HOST = saved;
    await client.shutdown();
  }
});

test("/ahp lets in its own token and a workspace token, and refuses the machine token, a wrong one and none", async () => {
  const bearer = (t) => ({ Authorization: `Bearer ${t}` });
  assert.equal(await upgradeStatus(`/ahp?tkn=${tokens.ahp}`), 101);
  assert.equal(await upgradeStatus("/ahp", bearer(tokens.ahp)), 101);
  assert.equal(await upgradeStatus("/ahp", bearer(tokens.a)), 101);
  assert.equal(await upgradeStatus(`/ahp?tkn=${tokens.machine}`), 401);
  assert.equal(await upgradeStatus("/ahp", bearer(tokens.machine)), 401);
  assert.equal(await upgradeStatus(`/ahp?tkn=${"0".repeat(64)}`), 401);
  assert.equal(await upgradeStatus("/ahp"), 401);
  assert.equal(await upgradeStatus("/ahp?tkn="), 401);
});

test("a workspace token lists, opens and is sent only its own workspace's sessions", async () => {
  await post([
    said({ sessionId: "scope", text: "mine" }),
    said({ workspace: "b", sessionId: "scope", text: "theirs" }),
  ]);
  const all = await connect();
  await all.hello();
  const theirs = await all.titled("b · theirs");
  assert.ok(theirs);
  const own = await connect(tokens.a);
  await own.hello(ROOT, theirs.resource, theirs.defaultChat);
  assert.ok(await own.titled("a · mine"));
  assert.ok((await own.list()).every((s) => s.title.startsWith("a")));
  for (const channel of [theirs.resource, theirs.defaultChat, "ahp-chat:/nope"])
    await assert.rejects(own.snapshot(channel), { code: -32008, message: "Not found" });

  await post([
    said({ workspace: "b", sessionId: "scope", id: "p2", text: "theirs again" }),
    said({ workspace: "b", sessionId: "scope-new", text: "theirs new" }),
    end({ workspace: "b", sessionId: "scope" }),
    said({ sessionId: "scope-new", text: "mine new" }),
  ]);
  await until("its own new session arrives", () =>
    own.got.some((m) => m.params?.summary?.title === "a · mine new"),
  );
  assert.ok(!JSON.stringify(own.got).includes("theirs"));
  assert.ok(!JSON.stringify(own.got).includes(theirs.resource));
  own.ws.close();
  all.ws.close();
});

test("the /ahp token is refused on every HTTP route", async () => {
  for (const [method, route] of [
    ["POST", "/api/tool"],
    ["POST", "/mcp"],
    ["GET", "/api/status"],
    ["GET", "/api/logs/stream?feature=a"],
    ["POST", "/api/acp/events"],
    ["GET", "/api/acp/stream"],
    ["GET", "/api/acp/conversation"],
    ["GET", "/api/events/stream"],
    ["GET", "/ahp"],
  ]) {
    const res = await fetchFresh(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { Authorization: `Bearer ${tokens.ahp}` },
    });
    assert.equal(res.status, 401, route);
  }
});

test("/ahp takes VS Code's origin and refuses a web page's and a null one", async () => {
  const url = `/ahp?tkn=${tokens.ahp}`;
  assert.equal(await upgradeStatus(url, { Origin: VSCODE }), 101);
  for (const Origin of ["https://example.com", "http://127.0.0.1:3002", "null", "", `x${VSCODE}`])
    assert.equal(await upgradeStatus(url, { Origin }), 403, Origin);
});

test("?tkn= and VS Code's origin open no other path, by HTTP or by upgrade", async () => {
  for (const route of ["/mcp", "/api/status", "/api/acp/conversation", "/ahp/", "/"])
    for (const token of [tokens.ahp, tokens.machine])
      assert.equal(await upgradeStatus(`${route}?tkn=${token}`, { Origin: VSCODE }), 404, route);
  for (const route of ["/api/status", "/ahp"]) {
    const url = `http://127.0.0.1:${port}${route}?tkn=${tokens.machine}`;
    assert.equal((await fetchFresh(url)).status, 401, route);
    assert.equal((await fetchFresh(url, { headers: { Origin: VSCODE } })).status, 403, route);
  }
});

test("chats are read-only, and a client's action comes back rejected and changes nothing", async () => {
  await post([said({ sessionId: "ro", text: "read only" }), end({ sessionId: "ro" })]);
  const c = await connect();
  await c.hello();
  const session = await c.titled("a · read only");
  assert.equal(session.chats[0].interactivity, "read-only");
  const before = await c.snapshot(session.defaultChat);
  assert.equal(before.state.interactivity, "read-only");
  const action = {
    type: "chat/turnStarted",
    turnId: "x",
    startedAt: new Date(0).toISOString(),
    message: { text: "do it", origin: { kind: "user" } },
  };
  for (const [i, channel] of [session.defaultChat, session.resource, ROOT].entries()) {
    c.notify("dispatchAction", { channel, clientSeq: i, action });
    const { params } = await until(`the rejection on ${channel}`, () =>
      c.got.find((m) => m.params?.origin?.clientSeq === i),
    );
    assert.equal(params.channel, channel);
    assert.deepEqual(params.origin, { clientId: "test", clientSeq: i });
    assert.equal(params.rejectionReason, "This host is read-only");
  }
  assert.deepEqual((await c.snapshot(session.defaultChat)).state, before.state);
  await assert.rejects(c.request("createSession", { channel: ROOT }), { code: -32601 });
  c.ws.close();
});

test("a session carries its branch, PR URLs and PR state, and a change to them arrives", async () => {
  const ws = path.join(root, "meta");
  const out = path.join(ws, "stages", "04_propose", "output");
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(path.join(ws, ".git"));
  fs.writeFileSync(path.join(ws, ".git", "HEAD"), "ref: refs/heads/me/meta\n");
  const pr = (dir, status) => {
    fs.mkdirSync(path.join(ws, dir, ".git"), { recursive: true });
    fs.writeFileSync(
      path.join(out, `pr-${dir}.md`),
      `---\nrepo: o/${dir}\nbranch: me/meta\nbase: main\nstatus: ${status}\nurl: https://github.com/o/${dir}/pull/1\n---\n# t\n\nbody\n`,
    );
  };
  pr("api", "merged");
  pr("web", "open");
  await post([said({ workspace: "meta", sessionId: "m", text: "with a PR" })]);
  const c = await connect();
  await c.hello(ROOT);
  const session = await c.titled("meta · with a PR");
  const urls = ["https://github.com/o/web/pull/1", "https://github.com/o/api/pull/1"];
  assert.deepEqual(session._meta, {
    git: { branchName: "me/meta" },
    github: { pullRequestUrls: urls, pullRequestState: "open" },
  });
  const snapshot = await c.snapshot(session.resource);
  assert.deepEqual(snapshot.state._meta, session._meta);

  pr("web", "merged");
  const changed = await until("the list gets the merge", () =>
    c.got.find((m) => m.method === "root/sessionSummaryChanged" && m.params.changes._meta),
  );
  assert.equal(changed.params.session, session.resource);
  assert.equal(changed.params.changes._meta.github.pullRequestState, "merged");
  const { _meta } = await until("the open session gets the merge", () => {
    const state = c.fold(snapshot, sessionReducer);
    return state._meta.github.pullRequestState === "merged" && state;
  });
  assert.equal(_meta.git.branchName, "me/meta");
  c.ws.close();
});

test("a tool update after its turn ended opens no turn", async () => {
  await post([
    said({ sessionId: "late", text: "late news" }),
    tool({ sessionId: "late" }),
    end({ sessionId: "late", at: 3000 }),
  ]);
  const c = await connect();
  await c.hello();
  const session = await c.titled("a · late news");
  const snapshot = await c.snapshot(session.defaultChat);
  await post([
    tool({ sessionId: "late", status: "completed" }),
    tool({ sessionId: "late", id: "t9", title: "Another" }),
    said({ sessionId: "late", id: "p2", text: "next" }),
  ]);
  const state = await until("the next prompt arrives", () => {
    const s = c.fold(snapshot);
    return s.activeTurn && s;
  });
  assert.equal(state.turns.length, 1);
  assert.equal(state.turns[0].duration, 2000);
  assert.equal(state.activeTurn.id, "p2");
  c.ws.close();
});

test("a loaded session replays into an idle chat", async () => {
  await post([said({ sessionId: "load", text: "before" }), tool({ sessionId: "load" })]);
  const c = await connect();
  await c.hello();
  const session = await c.titled("a · before");
  const snapshot = await c.snapshot(session.defaultChat);
  await post([
    { workspace: "a", sessionId: "load", id: "r", at: 2000, type: "reset" },
    said({ sessionId: "load", id: "o1", text: "old one" }),
    said({ sessionId: "load", id: "r1", role: "assistant", text: "answer" }),
    said({ sessionId: "load", id: "o2", text: "old two" }),
    end({ sessionId: "load" }),
  ]);
  const state = await until("the replay ends", () => {
    const s = c.fold(snapshot);
    return s.turns.length === 2 && !s.activeTurn && s;
  });
  assert.deepEqual(
    state.turns.map((t) => t.message.text),
    ["old one", "old two"],
  );
  assert.equal((await c.titled("a · old one")).status, SessionStatus.Idle);
  c.ws.close();
});

test("a second session in the same workspace keeps its own state", async () => {
  await post([
    said({ sessionId: "two-a", text: "first" }),
    said({ sessionId: "two-b", text: "second" }),
    {
      ...tool({ sessionId: "two-b", id: "q" }),
      type: "permission",
      status: undefined,
      options: [],
    },
    end({ sessionId: "two-a", reason: "failed" }),
  ]);
  const c = await connect();
  await c.hello();
  const first = await c.titled("a · first");
  const second = await c.titled("a · second");
  assert.equal(first.status, SessionStatus.Error);
  assert.equal(second.status, SessionStatus.InputNeeded);
  assert.equal((await c.snapshot(first.defaultChat)).state.turns.length, 1);
  assert.equal((await c.snapshot(second.defaultChat)).state.activeTurn.message.text, "second");
  c.ws.close();
});

test("the activity line arrives with a session and when it changes", async () => {
  const line = (text) => ({ workspace: "a", sessionId: "act", kind: "tool", text, at: 1 });
  await post([said({ sessionId: "act", text: "active" })], [line("Working")]);
  const c = await connect();
  await c.hello(ROOT);
  const session = await c.titled("a · active");
  assert.equal(session.activity, "Working");
  await post([], [line("Edit a.ts")]);
  await until("the new line", () => c.got.some((m) => m.params?.changes?.activity === "Edit a.ts"));
  c.ws.close();
});

test("a request that offers HTTP/2 still reaches its route", {
  skip:
    !("shouldUpgradeCallback" in http.createServer()) &&
    "this Node sends every Upgrade to the listener",
}, async () => {
  const status = await new Promise((resolve, reject) => {
    http
      .get(
        `http://127.0.0.1:${port}/api/status`,
        {
          agent: false,
          signal: AbortSignal.timeout(5000),
          headers: {
            Authorization: `Bearer ${tokens.machine}`,
            Connection: "Upgrade, HTTP2-Settings",
            Upgrade: "h2c",
            "HTTP2-Settings": "AAMAAABk",
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      )
      .on("error", reject);
  });
  assert.equal(status, 200);
});

test("a client that resets a refused upgrade leaves the daemon serving", async () => {
  for (let i = 0; i < 20; i++)
    await new Promise((resolve, reject) => {
      const socket = net.connect(port, "127.0.0.1", () => {
        const head = "Host: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n";
        socket.write(`GET /nope HTTP/1.1\r\n${head}`, () => socket.resetAndDestroy());
      });
      socket.on("close", resolve).on("error", reject);
    });
  assert.equal(await upgradeStatus("/nope"), 404);
  assert.equal(server.exitCode, null);
});

test("an unsubscribed chat sends nothing more, and opening it again gives all of it", async () => {
  await post([said({ sessionId: "unsub", text: "unsub" })]);
  const c = await connect();
  await c.hello(ROOT);
  const { defaultChat } = await c.titled("a · unsub");
  await c.snapshot(defaultChat);
  c.notify("unsubscribe", { channel: defaultChat });
  assert.deepEqual(await c.request("authenticate", { token: "x" }), {});
  await post([
    said({ sessionId: "unsub", id: "r1", role: "assistant", text: "missed" }),
    end({ sessionId: "unsub" }),
  ]);
  await until("the list still follows it", () =>
    c.got.some((m) => m.params?.changes?.status === SessionStatus.Idle),
  );
  assert.ok(!c.got.some((m) => m.method === "action" && m.params.channel === defaultChat));
  const { state } = await c.snapshot(defaultChat);
  assert.equal(state.turns[0].responseParts[0].content, "missed");
  c.ws.close();
});

test("a turn's end or a reset alone lists no session", async () => {
  await post([
    end({ sessionId: "never" }),
    { workspace: "a", sessionId: "never", id: "r", at: 1, type: "reset" },
    said({ sessionId: "after-never", text: "after never" }),
  ]);
  const c = await connect();
  assert.ok(await c.titled("a · after never"));
  assert.equal(await c.titled("a"), undefined);
  c.ws.close();
});

test("a session's project is its workspace, the same for each of its sessions", async () => {
  await post([
    said({ sessionId: "p1", text: "project one" }),
    said({ sessionId: "p2", text: "project two" }),
    said({ workspace: "b", sessionId: "p1", text: "project three" }),
  ]);
  const c = await connect();
  const one = await c.titled("a · project one");
  const { project } = one;
  assert.equal(project.displayName, "a");
  assert.match(project.uri, /^werkmeister-workspace:\/[0-9a-f]{32}$/);
  assert.deepEqual((await c.titled("a · project two")).project, project);
  const other = (await c.titled("b · project three")).project;
  assert.equal(other.displayName, "b");
  assert.notEqual(other.uri, project.uri);
  assert.deepEqual((await c.snapshot(one.resource)).state.project, project);
  c.ws.close();
});

test("the Authorization header wins over ?tkn=", async () => {
  const headers = { Authorization: `Bearer ${"0".repeat(64)}` };
  assert.equal(await upgradeStatus(`/ahp?tkn=${tokens.ahp}`, headers), 401);
});

test("an unparseable URL, bad JSON and params of the wrong type leave the daemon serving", async () => {
  const refused = await new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () =>
      socket.write(
        // Capitals: the header's case must not matter.
        "GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: WebSocket\r\n\r\n",
      ),
    );
    let text = "";
    socket.setTimeout(5000, () => reject(new Error("no answer to //")));
    socket.on("data", (d) => {
      text += d;
    });
    socket.on("end", () => resolve(text));
    socket.on("error", reject);
  });
  assert.match(refused, /^HTTP\/1\.1 400 /);

  await post([
    said({ sessionId: "odd", text: "odd times", at: 1e300 }),
    end({ sessionId: "odd", at: -1e300 }),
  ]);
  const c = await connect();
  c.raw("{nope");
  await until("a parse error", () => c.got.some((m) => m.error?.code === -32700));
  for (const text of [
    "null",
    "[]",
    "7",
    '"x"',
    '{"method":{"toString":1}}',
    '{"id":{},"method":"ping"}',
  ])
    c.raw(text);
  // Echoed back, an id this deep overflows JSON.stringify.
  c.raw(`{"id":${"[".repeat(200_000)}${"]".repeat(200_000)},"method":"ping"}`);
  await until("both ids of a wrong type are refused", () => {
    const refusals = c.got.filter((m) => m.error?.code === -32600);
    return refusals.length === 2 && refusals.every((m) => m.id === null);
  });
  for (const params of [
    null,
    [],
    "x",
    7,
    { channel: { toString: 1 } },
    { protocolVersions: [7] },
  ]) {
    for (const method of ["initialize", "reconnect", "subscribe", "listSessions", "nope"])
      await c.request(method, params).catch((e) => assert.ok(e.code < 0, e));
    for (const method of ["unsubscribe", "dispatchAction"]) c.notify(method, params);
  }
  await assert.rejects(c.request("initialize", { protocolVersions: ["99.0.0"] }), {
    code: -32005,
  });
  assert.equal(await c.request("ping", {}), null);
  const odd = await c.titled("a · odd times");
  assert.equal((await c.snapshot(odd.defaultChat)).state.turns[0].duration, 0);

  const big = await connect();
  big.raw("x".repeat(1024 * 1024 + 1));
  await until("the oversized message closes its connection", big.isClosed);
  assert.equal(await c.request("ping", {}), null);
  assert.equal(server.exitCode, null);
  c.ws.close();
});

test("a reconnect gets the whole conversation again, at the 512 kB limit", async () => {
  const entries = Array.from({ length: 70 }, (_, i) =>
    said({ sessionId: "long", id: `r${i}`, role: "assistant", text: `${i}:${"x".repeat(8000)}` }),
  );
  await post([said({ sessionId: "long", text: "long one" })]);
  for (let i = 0; i < entries.length; i += 10) await post(entries.slice(i, i + 10));
  const c = await connect();
  await c.hello();
  const session = await c.titled("a · long one");
  c.ws.terminate();

  const again = await connect();
  const { type, snapshots } = await again.request("reconnect", {
    channel: ROOT,
    clientId: "test",
    lastSeenServerSeq: 1,
    // The chat twice: it is sent once.
    subscriptions: [ROOT, session.defaultChat, session.defaultChat, "ahp-chat:/gone"],
  });
  assert.equal(type, "snapshot");
  assert.deepEqual(
    snapshots.map((s) => s.resource),
    [ROOT, session.defaultChat],
  );
  const { activeTurn } = snapshots[1].state;
  // The oldest entries were dropped, the prompt among them.
  assert.equal(activeTurn.message.text, "(earlier messages are not kept)");
  assert.ok(activeTurn.responseParts.length > 55);
  assert.ok(activeTurn.responseParts.at(-1).content.startsWith("69:"));
  await post([said({ sessionId: "long", id: "r70", role: "assistant", text: "live" })]);
  await until("live news after the reconnect", () =>
    again.got.some((m) => m.params?.action?.part?.content === "live"),
  );
  again.ws.close();
});

test("removing a workspace's token closes its connection", async () => {
  const c = await connect(tokens.gone);
  const other = await connect(tokens.a);
  await c.hello();
  inState(() => revokeWorkspaceToken("gone"));
  await until("the connection closes", c.isClosed);
  assert.equal(other.isClosed(), false);
  other.ws.close();
});

test("replacing the token closes connections using the old one and lets the new one in", async () => {
  const old = tokens.ahp;
  const c = await connect(old);
  await c.hello();
  await sleep(500);
  assert.equal(c.isClosed(), false, "closed while its token was still good");
  tokens.ahp = inState(() => mintAhpToken(true));
  await until("the old connection closes", c.isClosed);
  assert.equal(await upgradeStatus(`/ahp?tkn=${old}`), 401);
  assert.equal(await upgradeStatus(`/ahp?tkn=${tokens.ahp}`), 101);
});

test("a client that stops reading is cut off", { timeout: 60_000 }, async () => {
  await post([said({ sessionId: "flood", text: "flood" })]);
  const c = await connect();
  await c.hello();
  const { defaultChat } = await c.titled("a · flood");
  await c.snapshot(defaultChat);
  c.ws.pause();
  // 16 MB: past what the kernel's socket buffers take before the daemon has to hold any.
  for (let i = 0; i < 20; i++)
    await Promise.all(
      Array.from({ length: 10 }, (_, j) =>
        post(
          Array.from({ length: 10 }, (_, k) =>
            said({
              sessionId: "flood",
              id: `r${i}-${j}-${k}`,
              role: "assistant",
              text: "x".repeat(8000),
            }),
          ),
        ),
      ),
    );
  c.ws.resume();
  await until("the connection closes", c.isClosed);
});

test("past 200 sessions the quietest is removed", async () => {
  const c = await connect();
  await c.hello(ROOT);
  await post([said({ sessionId: "quiet", text: "quiet" })]);
  const quiet = await c.titled("a · quiet");
  await c.snapshot(quiet.defaultChat);
  for (let i = 0; i < 200; i += 50)
    await post(
      Array.from({ length: 50 }, (_, j) => said({ sessionId: `n${i + j}`, text: `n${i + j}` })),
    );
  await until("the quietest goes", () =>
    c.got.some((m) => m.method === "root/sessionRemoved" && m.params.session === quiet.resource),
  );
  const left = await c.list();
  assert.equal(left.length, 200);
  assert.ok(left.some((s) => s.title === "a · n0"));
  await assert.rejects(c.snapshot(quiet.defaultChat), { code: -32008 });
  c.ws.close();
});

test("the token reaches no daemon output and no file but its own", async () => {
  // The tests above connected with it, were refused with it and sent malformed requests beside it.
  assert.equal(await upgradeStatus(`/ahp?tkn=${tokens.ahp}`), 101);
  assert.match(daemonOutput, /listening/);
  assert.ok(!daemonOutput.includes(tokens.ahp));
  assert.ok(!daemonOutput.includes("tkn="));
  const holding = fs
    .readdirSync(tmp, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => path.join(f.parentPath, f.name))
    .filter((f) => fs.readFileSync(f, "utf8").includes(tokens.ahp));
  assert.deepEqual(holding, [path.join(reg, "ahp-token")]);
});

// Last: it ends the daemon the tests above share.
test("SIGTERM ends the daemon with an /ahp client connected", async () => {
  const c = await connect();
  await c.hello(ROOT);
  const exited = new Promise((resolve) => server.once("exit", resolve));
  server.kill("SIGTERM");
  assert.equal(await Promise.race([exited, sleep(5000, "still running", { ref: false })]), 0);
  await until("the client is told", c.isClosed);
});
