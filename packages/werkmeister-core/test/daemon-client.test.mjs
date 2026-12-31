// SW-184: the thin-client side. A tiny node:http server stands in for the
// daemon, so fetch, the SSE parsing and the abort wiring are the real ones.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";

import { collectingReporter, withReporter } from "../dist/reporter.js";

const seen = [];
let openStreams = 0;
const daemon = http.createServer(async (req, res) => {
  // SW-402: a socket per request, so the client pools none for a loaded host to reset.
  res.setHeader("connection", "close");
  let body = "";
  for await (const chunk of req) body += chunk;
  seen.push({
    url: req.url,
    auth: req.headers.authorization,
    build: req.headers["x-werkmeister-build"],
    body,
  });
  if (req.url === "/api/tool") {
    const { name } = JSON.parse(body);
    // SW-254: a daemon older than the CLI doesn't register newer tools; the MCP SDK says so.
    const unknown = name === "scheduler" || name === "lost";
    res.writeHead(name === "boom" || unknown ? 400 : 200, {
      "content-type": "application/json",
      "x-werkmeister-build": "1.0.0 @ 2026-10-31T10:16:00Z",
    });
    return res.end(
      JSON.stringify(
        name === "boom"
          ? { error: "it broke", code: "NOT_RUNNING" }
          : unknown
            ? {
                error: `${name === "lost" ? "" : "MCP error -32602: "}Tool ${name} not found`,
                code: "TOOL",
              }
            : { structuredContent: { ok: name }, text: "done" },
      ),
    );
  }
  if (req.url.startsWith("/api/logs/stream")) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify("line one\n")}\n\n`);
    res.write(`data: ${JSON.stringify("line\ntwo\n")}\n\n`);
    if (req.url.includes("service=done")) return res.end("event: end\ndata: \n\n");
    openStreams++;
    req.socket.once("close", () => openStreams--);
    return;
  }
  res.writeHead(404).end();
});

let client;
let home;
before(async () => {
  await new Promise((resolve) => daemon.listen(0, "127.0.0.1", resolve));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "daemon-client-"));
  process.env.HOME = home;
  process.env.WERKMEISTER_HOST = `http://127.0.0.1:${daemon.address().port}`;
  client = await import("../dist/daemon_client.js");
});
after(() => {
  delete process.env.WERKMEISTER_HOST;
  daemon.close();
  // A no-match --test-name-pattern skips before() but still runs after() (SW-816).
  if (home) fs.rmSync(home, { recursive: true, force: true });
});

test("daemonToken: env, then the workspace's own token, then the machine token", () => {
  const ws = path.join(home, "ws");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.mkdirSync(path.join(home, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(home, ".werkmeister", "mcp-token"), "machine\n");
  assert.equal(client.daemonToken(ws), "machine");
  fs.writeFileSync(path.join(ws, ".werkmeister", "token"), "workspace\n");
  assert.equal(client.daemonToken(ws), "workspace");
  assert.equal(client.daemonToken(), "machine");
  process.env.WERKMEISTER_MCP_TOKEN = "env";
  try {
    assert.equal(client.daemonToken(ws), "env");
  } finally {
    delete process.env.WERKMEISTER_MCP_TOKEN;
  }
});

/** Runs *fn* with a sender whose daemon is *handler*; restores the shared one. */
async function withAcpDaemon(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const shared = process.env.WERKMEISTER_HOST;
  process.env.WERKMEISTER_HOST = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(client.acpActivitySender({ token: "t" }));
  } finally {
    process.env.WERKMEISTER_HOST = shared;
    server.closeAllConnections();
    server.close();
  }
}
const acpChunk = (text, id = "m1") => ({
  workspace: "a",
  sessionId: "s1",
  id,
  at: 1,
  type: "message",
  role: "assistant",
  text,
});

test("acpActivitySender: a long reply reaches a slow daemon whole, in bodies under its 100 kB limit (SW-1644)", async () => {
  const bodies = [];
  await withAcpDaemon(
    async (req, res) => {
      req.setEncoding("utf8");
      let body = "";
      for await (const chunk of req) body += chunk;
      bodies.push(body);
      setTimeout(() => res.writeHead(204).end(), 50);
    },
    async (sender) => {
      const chunks = Array.from({ length: 500 }, (_, i) => `${i}:${"é".repeat(300)} `);
      for (const c of chunks.slice(0, 100)) sender.sendEntry(acpChunk(c));
      void sender.flush();
      for (const c of chunks.slice(100)) sender.sendEntry(acpChunk(c));
      sender.send({ workspace: "a", sessionId: "s1", kind: "message", text: "line", at: 1 });
      await sender.flush();
      const posts = bodies.map((b) => JSON.parse(b));
      assert.equal(
        posts
          .flatMap((p) => p.entries ?? [])
          .map((e) => e.text)
          .join(""),
        chunks.join(""),
      );
      assert.deepEqual(
        posts.flatMap((p) => p.events ?? []).map((a) => a.text),
        ["line"],
      );
      assert.ok(bodies.length > 3);
      assert.ok(bodies.every((b) => Buffer.byteLength(b) < 100 * 1024));
    },
  );
});

test("acpActivitySender: a flush gives up at the first post that fails (SW-1644)", async () => {
  let posts = 0;
  await withAcpDaemon(
    (req) => {
      posts++;
      req.socket.destroy();
    },
    async (sender) => {
      for (let i = 0; i < 40; i++) sender.sendEntry(acpChunk("x".repeat(8000), `m${i}`));
      await sender.flush();
      assert.equal(posts, 1);
      sender.sendEntry(acpChunk("next"));
      await sender.flush();
      assert.equal(posts, 2);
    },
  );
});

test("acpActivitySender: flushes behind a hung daemon become one, which stops at its failed lines (SW-1644)", async () => {
  let posts = 0;
  let arrived;
  const first = new Promise((resolve) => {
    arrived = resolve;
  });
  await withAcpDaemon(
    (req) => {
      posts++;
      if (posts === 1) arrived(req);
      else req.socket.destroy();
    },
    async (sender) => {
      sender.sendEntry(acpChunk("first"));
      void sender.flush();
      const held = await first;
      sender.send({ workspace: "a", sessionId: "s1", kind: "message", text: "line", at: 1 });
      let last;
      for (let i = 0; i < 5; i++) {
        sender.sendEntry(acpChunk("more", `m${i}`));
        last = sender.flush();
      }
      held.socket.destroy();
      await last;
      assert.equal(posts, 2);
    },
  );
});

test("acpActivitySender: a reset outlives a failed post and a replay over the limit, and goes first, once (SW-1644)", async () => {
  const got = [];
  let failing = true;
  const reset = { workspace: "a", sessionId: "s1", id: "r1", at: 1, type: "reset" };
  await withAcpDaemon(
    async (req, res) => {
      if (failing) return req.socket.destroy();
      req.setEncoding("utf8");
      let body = "";
      for await (const chunk of req) body += chunk;
      got.push(...JSON.parse(body).entries);
      res.writeHead(204).end();
    },
    async (sender) => {
      sender.sendEntry(acpChunk("before the load"));
      sender.sendEntry(reset);
      await sender.flush();
      failing = false;
      for (let i = 0; i < 100; i++) sender.sendEntry(acpChunk("x".repeat(8000), `m${i}`));
      await sender.flush();
      assert.deepEqual(got[0], reset);
      assert.equal(got.at(-1).id, "m99");
      sender.sendEntry(acpChunk("next"));
      await sender.flush();
      assert.equal(got.filter((e) => e.type === "reset").length, 1);
    },
  );
});

test("acpActivitySender: a second reset outlives the first one's post, and a post the daemon refuses (SW-1644)", async () => {
  const got = [];
  const reset = (id) => ({ workspace: "a", sessionId: "s1", id, at: 1, type: "reset" });
  let sender;
  await withAcpDaemon(
    async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      got.push(...JSON.parse(body).entries.map((e) => e.id));
      if (got.length === 1) sender.sendEntry(reset("r2"));
      res.writeHead(got.length === 2 ? 500 : 204).end();
    },
    async (s) => {
      sender = s;
      sender.sendEntry(reset("r1"));
      for (let i = 0; i < 4; i++) await sender.flush();
      assert.deepEqual(got, ["r1", "r2", "r2"]);
    },
  );
});

test("daemonPort: WERKMEISTER_MCP_PORT, else 3002", () => {
  assert.equal(client.daemonPort(), 3002);
  process.env.WERKMEISTER_MCP_PORT = "4555";
  try {
    assert.equal(client.daemonPort(), 4555);
  } finally {
    delete process.env.WERKMEISTER_MCP_PORT;
  }
});

test("callTool posts the call with the bearer token and returns data and text", async () => {
  const r = await client.callTool("status", { detail: false }, { token: "t0k" });
  assert.deepEqual(r, { data: { ok: "status" }, text: "done" });
  const last = seen.at(-1);
  assert.equal(last.auth, "Bearer t0k");
  assert.deepEqual(JSON.parse(last.body), { name: "status", arguments: { detail: false } });
});

test("a tool error is a SandboxError with the daemon's code", async () => {
  await assert.rejects(client.callTool("boom", {}, { token: "t" }), {
    name: "SandboxError",
    code: "NOT_RUNNING",
    message: "it broke",
  });
});

test("a tool the daemon doesn't register names the older daemon and `werkmeister daemon restart`", async () => {
  for (const name of ["scheduler", "lost"]) {
    await assert.rejects(client.callTool(name, {}, { token: "t" }), (e) => {
      assert.equal(e.name, "SandboxError");
      assert.equal(e.code, "DAEMON_STALE");
      assert.match(e.message, new RegExp(`\`${name}\``));
      assert.match(e.message, /older than this CLI/);
      assert.match(e.message, /`werkmeister daemon restart`/);
      return true;
    });
  }
});

test("a daemon that is not listening is DaemonUnavailable, so a caller can fall back", async () => {
  const prev = process.env.WERKMEISTER_HOST;
  process.env.WERKMEISTER_HOST = "http://127.0.0.1:1";
  try {
    await assert.rejects(client.callTool("status"), (e) => {
      assert.ok(e instanceof client.DaemonUnavailable);
      assert.equal(e.code, "DAEMON_DOWN");
      return true;
    });
  } finally {
    process.env.WERKMEISTER_HOST = prev;
  }
});

test("streamLogs delivers each SSE chunk whole, and settles on `event: end`", async () => {
  const chunks = [];
  const tail = client.streamLogs("ws", "done", (c) => chunks.push(c), { token: "t" });
  await tail.done;
  assert.deepEqual(chunks, ["line one\n", "line\ntwo\n"]);
  assert.match(seen.at(-1).url, /feature=ws&service=done/);
});

test("stop() closes the stream and settles done", async () => {
  const chunks = [];
  const tail = client.streamLogs("ws", null, (c) => chunks.push(c), { token: "t" });
  while (chunks.length < 2) await new Promise((r) => setTimeout(r, 10));
  assert.equal(openStreams, 1);
  tail.stop();
  await tail.done;
  for (let i = 0; openStreams > 0 && i < 100; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(openStreams, 0);
});

test("interceptsFromSnapshot rebuilds the Map shape the extension renders from the tool's JSON", async () => {
  const { interceptsFromSnapshot } = await import("../dist/sandbox.js");
  const row = { feature: "a", service: "api", state: "active" };
  const r = interceptsFromSnapshot(
    JSON.parse(
      JSON.stringify({
        available: true,
        installed: true,
        connected_namespace: "dev",
        intercepts: [row],
        remote_services: ["api", "web"],
      }),
    ),
  );
  assert.equal(r.connectedNamespace, "dev");
  assert.deepEqual(r.byFeature.get("a")?.get("api"), row);
  assert.deepEqual([...r.remoteServices], ["api", "web"]);
});

test("buildOf: the nearest package.json's version and the entry's mtime; null when unreadable", () => {
  const pkg = path.join(home, "pkg");
  const entry = path.join(pkg, "dist", "main.js");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ version: "1.0.0" }));
  fs.writeFileSync(entry, "");
  fs.utimesSync(entry, new Date("2026-10-31T10:16:00Z"), new Date("2026-10-31T10:16:00Z"));
  assert.equal(client.buildOf(entry), "1.0.0 @ 2026-10-31T10:16:00Z");
  fs.utimesSync(entry, new Date("2026-11-01T21:54:00Z"), new Date("2026-11-01T21:54:00Z"));
  assert.equal(client.buildOf(entry), "1.0.0 @ 2026-11-01T21:54:00Z");
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ version: "1.1.0" }));
  assert.equal(client.buildOf(entry), "1.1.0 @ 2026-11-01T21:54:00Z");
  assert.equal(client.buildOf(path.join(pkg, "gone.js")), null);
  assert.equal(client.buildOf(undefined), null);
});

const callsWarning = async (n) => {
  const reporter = collectingReporter();
  await withReporter(reporter, async () => {
    for (let i = 0; i < n; i++) await client.callTool("status", {}, { token: "t" });
  });
  return reporter.text();
};

test("callTool sends no build and never warns until the CLI sets one", async () => {
  assert.equal(await callsWarning(1), "");
  assert.equal(seen.at(-1).build, undefined);
});

test("callTool sends the on-disk build and warns once per process when the daemon loaded another", async () => {
  client.expectDaemonBuild(() => "1.0.0 @ 2026-10-31T10:16:00Z");
  assert.equal(await callsWarning(1), "");
  assert.equal(seen.at(-1).build, "1.0.0 @ 2026-10-31T10:16:00Z");

  client.expectDaemonBuild(() => "1.0.0 @ 2026-11-01T21:54:00Z");
  const text = await callsWarning(3);
  assert.equal(text.match(/older build/g)?.length, 1, text);
  assert.match(
    text,
    /loaded 1\.0\.0 @ 2026-10-31T10:16:00Z, on disk 1\.0\.0 @ 2026-11-01T21:54:00Z/,
  );
  assert.match(text, /`werkmeister daemon restart`/);
  assert.deepEqual(
    seen.slice(-3).map((c) => c.build),
    Array(3).fill("1.0.0 @ 2026-11-01T21:54:00Z"),
  );
});
