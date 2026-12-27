// `sandbox connect` runs as a tool ON the MCP server, and infra.up() calls
// startAll(). Without the guard below, a stale dist/ makes start() SIGTERM the
// pid in the file -- which is the process serving the request.
//
// Hermetic: os.homedir() honours $HOME on POSIX, so the whole PID-file state
// dir moves to a tmpdir. And an ephemeral port, not MCP.port: when the guard
// missed (SW-106's rename left this test writing a PID file the module no
// longer read), start() killed the host's server on 3002 and orphaned its own
// there (SW-137).

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { dotDir } from "../dist/dot_dir.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { ALL, DASHBOARD, MCP, start, stop } from "../dist/web_servers.js";

test("MCP is one of the servers `sandbox connect` brings up, on its own stem", () => {
  assert.ok(ALL.includes(MCP));
  assert.equal(MCP.port, 3002);
  // DASHBOARD already holds "mcp-server"; a collision would make the two apps
  // share a PID file and reap each other.
  assert.notEqual(MCP.stem, DASHBOARD.stem);
  assert.equal(MCP.stem, "sandbox-mcp");
});

test("only MCP binds wide -- DASHBOARD stays loopback-only", () => {
  // A container has no loopback route to the host, so apps/werkmeister-mcp must bind
  // 0.0.0.0. DASHBOARD is unauthenticated and must never inherit that env
  // var, or its tools become reachable from the network.
  assert.deepEqual(MCP.env, { HOST: "0.0.0.0" });
  assert.equal(DASHBOARD.env?.HOST, undefined);
});

test("start() leaves a server alone when the PID file is this very process", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "web-servers-self-"));
  const prev = process.env.HOME;
  const prevConfig = process.env.WERKMEISTER_CONFIG_FILE;
  process.env.HOME = home;
  // The default home of *home*, pinned: a caller's own CONFIG_FILE must not move the PID file (SW-622).
  process.env.WERKMEISTER_CONFIG_FILE = path.join(dotDir(home), "config.yaml");
  const pidFile = path.join(dotDir(home), `${MCP.stem}.pid`);
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  fs.writeFileSync(pidFile, String(process.pid));
  const port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  try {
    const reporter = collectingReporter();
    const ok = await withReporter(reporter, () => start({ ...MCP, port }, false));
    assert.equal(ok, true);
    assert.match(reporter.text(), /this process/);
    // Nothing was stopped, so nothing removed the file.
    assert.equal(fs.readFileSync(pidFile, "utf8"), String(process.pid));
  } finally {
    // A missed guard spawned a detached server; don't leave it running.
    try {
      const pid = Number(fs.readFileSync(pidFile, "utf8"));
      if (pid !== process.pid) process.kill(pid, "SIGKILL");
    } catch {}
    if (prev === undefined) delete process.env.HOME;
    else process.env.HOME = prev;
    if (prevConfig === undefined) delete process.env.WERKMEISTER_CONFIG_FILE;
    else process.env.WERKMEISTER_CONFIG_FILE = prevConfig;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("with a relocated config, start() and stop() leave the machine's server alone (SW-622)", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "web-servers-moved-"));
  const prev = process.env.HOME;
  const prevConfig = process.env.WERKMEISTER_CONFIG_FILE;
  process.env.HOME = home;
  process.env.WERKMEISTER_CONFIG_FILE = path.join(home, "scratch", "config.yaml");
  // Stands for the host's server: a listener this test owns, with no PID file the moved home can see.
  // It hangs up, so start()'s health check fails at once instead of after its 2 s limit.
  const held = net.createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
  await new Promise((resolve) => held.once("listening", resolve));
  const { port } = held.address();
  try {
    const reporter = collectingReporter();
    await withReporter(reporter, () => start({ ...MCP, port }, false));
    assert.equal(await withReporter(reporter, () => stop({ ...MCP, port })), false);
    assert.match(reporter.text(), /WERKMEISTER_CONFIG_FILE is not the default home/);
    assert.equal(held.listening, true);
  } finally {
    held.close();
    if (prev === undefined) delete process.env.HOME;
    else process.env.HOME = prev;
    if (prevConfig === undefined) delete process.env.WERKMEISTER_CONFIG_FILE;
    else process.env.WERKMEISTER_CONFIG_FILE = prevConfig;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
