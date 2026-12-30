// SW-758: the plugin and the CLI update separately. A core function the pane's script calls but the installed
// core lacks must name the updates to make, in both of the script's modes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { SCRIPT, serveArgv } from "../hooks/core-child.ts";

const dirs = [];
const kids = [];
after(() => {
  for (const k of kids) k.kill("SIGKILL");
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A stub core exporting only *sdk*, and an env whose PATH holds only node. */
function stub(sdk) {
  const root = mkdtempSync(join(tmpdir(), "sw758-"));
  dirs.push(root);
  const core = join(root, "node_modules", "werkmeister-core");
  const yaml = join(root, "node_modules", "yaml");
  for (const d of [core, yaml, join(root, "bin")]) mkdirSync(d, { recursive: true });
  writeFileSync(
    join(core, "package.json"),
    JSON.stringify({ name: "werkmeister-core", type: "module", exports: { "./sdk": "./sdk.mjs" } }),
  );
  writeFileSync(join(core, "sdk.mjs"), sdk);
  writeFileSync(join(yaml, "package.json"), JSON.stringify({ name: "yaml", main: "index.js" }));
  writeFileSync(join(yaml, "index.js"), "module.exports = { parse: JSON.parse };\n");
  symlinkSync(process.execPath, join(root, "bin", "node"));
  return {
    PATH: join(root, "bin"),
    HOME: root,
    TMPDIR: root,
    WERKMEISTER_CORE_PATH: join(core, "package.json"),
  };
}

/** The first stdout line of *argv*, failing if the child exits without one. */
function firstLine(argv, env, stdin) {
  const child = spawn(argv[0], argv.slice(1), { env, stdio: ["pipe", "pipe", "pipe"] });
  kids.push(child);
  child.stdin.end(stdin);
  return new Promise((resolve, reject) => {
    let text = "";
    let err = "";
    child.stderr.on("data", (c) => {
      err += c;
    });
    child.stdout.on("data", (c) => {
      text += c;
      const nl = text.indexOf("\n");
      if (nl >= 0) resolve(JSON.parse(text.slice(0, nl)));
    });
    child.on("close", (code) => reject(new Error(`core child exited ${code}: ${err}`)));
  });
}

const oneShot = (env, req) =>
  firstLine(["node", "--input-type=module", "-e", SCRIPT], env, JSON.stringify(req));

const post = (socketPath, body) =>
  new Promise((resolve, reject) => {
    const req = request({ socketPath, path: "/op", method: "POST" }, (res) => {
      let b = "";
      res.on("data", (c) => {
        b += c;
      });
      res.on("end", () => resolve(JSON.parse(b)));
    });
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });

const mismatch = (fn) =>
  `The werkmeister plugin and CLI are on different versions (core.${fn} is missing). Update both: npm i -g werkmeister@latest and claude plugin update werkmeister@werkmeister, then restart Claude.`;

test("a press on a core without the function names both updates", async () => {
  const env = stub("export const other = 1;");
  assert.deepEqual(await oneShot(env, { op: "start-args", path: "/x" }), {
    ok: false,
    error: mismatch("startArgs"),
  });
  // `(core.infraUp ?? core.up)()` with neither: the newer name is the one to look for.
  assert.equal((await oneShot(env, { op: "connect" })).error, mismatch("infraUp"));
});

test("a polled read on a core without the function names both updates", async () => {
  const env = stub("export const other = 1;");
  const { sock } = await firstLine(serveArgv(), env, "");
  const reply = await post(sock, { op: "workspace-prs" });
  assert.deepEqual(reply, { ok: false, error: mismatch("getWorkspacePRs") });
});

test("a core that only has the old name still connects", async () => {
  const env = stub("export const up = async () => true;");
  assert.deepEqual(await oneShot(env, { op: "connect" }), { ok: true, result: { ok: true } });
});

test("sessions-full gives core's count for the workspace, and null on a core without it (SW-1485)", async () => {
  const req = { op: "sessions-full", path: "/x" };
  const env = stub("export const sessionsFull = async (dir) => ({ dir, live: 4, limit: 4 });");
  assert.deepEqual(await oneShot(env, req), {
    ok: true,
    result: { dir: "/x", live: 4, limit: 4 },
  });
  assert.deepEqual(await oneShot(stub("export const other = 1;"), req), { ok: true, result: null });
});

test("a TypeError from inside core keeps its own text", async () => {
  const env = stub("export const startArgs = () => { const row = {}; return row.missing(); };");
  assert.deepEqual(await oneShot(env, { op: "start-args", path: "/x" }), {
    ok: false,
    error: "row.missing is not a function",
  });
});
