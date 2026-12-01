// SW-1306: the pane's real core-child SCRIPT in --serve mode, started with startCoreChild's own argv, against a
// stub werkmeister-core. The kit tests fake process.spawn, so a broken argv or handshake shows only here.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { serveArgv } from "../hooks/core-child.ts";

const SDK = `
import { existsSync, writeFileSync } from "node:fs";
export const issueTracker = () => ({ url: (k) => k, label: "stub" });
export const listWorkspaces = async () => ({ workspaces: [] });
export const getWorkspaceStatuses = async () => [{ name: "stub-status" }];
// Held until the test writes the release file, so a request stays in flight across the stale check.
export const watchPrs = async () => {
  writeFileSync(process.env.STUB_STARTED, "");
  while (!existsSync(process.env.STUB_RELEASE)) await new Promise((r) => setTimeout(r, 20));
  return { held: true };
};
// Present so that refusing a press can only come from the --serve allowlist.
export const runWorkspaceAction = async () => ({ pressed: true });
`;

const dirs = [];
const kids = [];
after(() => {
  for (const k of kids) k.kill("SIGKILL");
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A temp dir with a stub werkmeister-core (and the yaml it requires) and a PATH holding only node. */
function stubCore() {
  const root = mkdtempSync(join(tmpdir(), "sw1306-"));
  dirs.push(root);
  const core = join(root, "node_modules", "werkmeister-core");
  mkdirSync(core, { recursive: true });
  writeFileSync(
    join(core, "package.json"),
    JSON.stringify({ name: "werkmeister-core", type: "module", exports: { "./sdk": "./sdk.mjs" } }),
  );
  writeFileSync(join(core, "sdk.mjs"), SDK);
  const yaml = join(root, "node_modules", "yaml");
  mkdirSync(yaml);
  writeFileSync(join(yaml, "package.json"), JSON.stringify({ name: "yaml", main: "index.js" }));
  writeFileSync(join(yaml, "index.js"), "module.exports = { parse: JSON.parse };\n");
  // A stub-only PATH: the child finds node and nothing else it could run.
  mkdirSync(join(root, "bin"));
  symlinkSync(process.execPath, join(root, "bin", "node"));
  return {
    root,
    sdk: join(core, "sdk.mjs"),
    started: join(root, "started"),
    release: join(root, "release"),
    corePath: join(core, "package.json"),
  };
}

function serve(stub) {
  const [cmd, ...args] = serveArgv();
  const child = spawn(cmd, args, {
    env: {
      PATH: join(stub.root, "bin"),
      HOME: stub.root,
      TMPDIR: stub.root,
      WERKMEISTER_CORE_PATH: stub.corePath,
      STUB_STARTED: stub.started,
      STUB_RELEASE: stub.release,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  kids.push(child);
  const exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
  let err = "";
  child.stderr.on("data", (c) => {
    err += c;
  });
  // The socket the handshake line names, as startCoreChild reads it; any other line fails the test.
  const sock = new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (c) => {
      out += c;
      const nl = out.indexOf("\n");
      if (nl < 0) return;
      const line = out.slice(0, nl);
      const o = JSON.parse(line);
      if (o.ok === true && typeof o.sock === "string") resolve(o.sock);
      else reject(new Error(`bad handshake: ${line}`));
    });
    // A node that rejects the argv (`bad option: --serve`) exits before any stdout line.
    exited.then(({ code }) =>
      reject(new Error(`core child exited ${code} before its handshake: ${err}`)),
    );
  });
  return { child, exited, sock };
}

/** Waits for *path* to exist, failing after 10 s so a broken child cannot keep the run alive. */
async function until(path) {
  for (const end = Date.now() + 10000; !existsSync(path); ) {
    if (Date.now() > end) throw new Error(`${path} never appeared`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** One request on the child's socket, the way viaChild sends it. */
const post = (sock, body) =>
  new Promise((resolve, reject) => {
    const req = request({ socketPath: sock, path: "/op", method: "POST" }, (res) => {
      let b = "";
      res.on("data", (c) => {
        b += c;
      });
      res.on("end", () => resolve(JSON.parse(b)));
    });
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });

test("serves the polled ops, refuses a press, from a 0700 socket folder", {
  timeout: 20000,
}, async () => {
  const stub = stubCore();
  const sock = await serve(stub).sock;
  assert.equal(dirname(dirname(sock)), stub.root);
  assert.equal(statSync(dirname(sock)).mode & 0o777, 0o700);
  assert.deepEqual(await post(sock, { op: "workspace-status", timeoutMs: 5000 }), {
    ok: true,
    result: [{ name: "stub-status" }],
  });
  assert.deepEqual(await post(sock, { op: "list-workspaces", timeoutMs: 5000 }), {
    ok: true,
    result: { workspaces: [] },
  });
  assert.deepEqual(await post(sock, { op: "workspace-action", name: "x" }), {
    ok: false,
    error: "op workspace-action is not served here",
  });
});

test("a rebuilt core answers { stale, retiring }, and the child exits once the request in flight is answered", {
  timeout: 20000,
}, async () => {
  const stub = stubCore();
  const { child, exited, sock: started } = serve(stub);
  const sock = await started;
  const held = post(sock, { op: "pr-watch", timeoutMs: 15000 });
  await until(stub.started);
  const later = new Date(Date.now() + 10000);
  utimesSync(stub.sdk, later, later);
  assert.deepEqual(await post(sock, { op: "list-workspaces" }), {
    stale: true,
    retiring: true,
  });
  assert.equal(child.exitCode, null, "the child waits for the request in flight");
  writeFileSync(stub.release, "");
  assert.deepEqual(await held, { ok: true, result: { held: true, pushDir: null }, retiring: true });
  assert.deepEqual(await exited, { code: 0, signal: null });
  assert.equal(existsSync(dirname(sock)), false, "socket folder removed on exit");
});

test("SIGTERM removes the socket folder", { timeout: 20000 }, async () => {
  const stub = stubCore();
  const { child, exited, sock: started } = serve(stub);
  const sock = await started;
  assert.ok(existsSync(sock));
  child.kill("SIGTERM");
  assert.deepEqual(await exited, { code: 0, signal: null });
  assert.equal(existsSync(dirname(sock)), false);
});
