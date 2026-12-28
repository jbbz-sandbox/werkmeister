// SW-1305: a pane and six bands, each its own real `--serve` child, cost the machine one sweep. The daemon here is
// a stub that shares a read the way its `status` tool does (apps/werkmeister-mcp/shared-read.test.mjs).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { serveArgv } from "../hooks/core-child.ts";

const SDK = `
import { appendFileSync } from "node:fs";
const own = (what) => appendFileSync(process.env.STUB_SWEEPS, what + "\\n");
export const getWorkspaceStatuses = async () => (own("status"), { statuses: [], infra: null, engineError: "Can't reach the Docker engine" });
export const getWorkspaceResources = async () => (own("resources"), { projects: {}, host: "own" });
export const callTool = process.env.STUB_OLD ? undefined : async (name, args, opts) => {
  const res = await fetch(process.env.STUB_DAEMON, { method: "POST", body: JSON.stringify({ name, args }) }).catch(() => {
    if (opts?.retry !== false) throw new Error("waited 15 s for the daemon with no rows shown");
    throw Object.assign(new Error("daemon not reachable"), { code: "DAEMON_DOWN" });
  });
  const body = await res.json();
  if (body.error) throw Object.assign(new Error(body.error), { code: body.code });
  return { data: body, text: "" };
};
`;

const root = mkdtempSync(join(tmpdir(), "sw1305-"));
const kids = [];
const sweeps = join(root, "sweeps");
/** What the children swept by themselves since the last look. */
const own = () => {
  const lines = readFileSync(sweeps, "utf8").split("\n").filter(Boolean);
  writeFileSync(sweeps, "");
  return lines;
};

let error = null;
let swept = 0;
let last = null;
const asked = [];
const daemon = createServer((req, res) => {
  let b = "";
  req.on("data", (c) => {
    b += c;
  });
  req.on("end", async () => {
    const { name, args } = JSON.parse(b);
    asked.push([name, args]);
    if (error) return res.end(JSON.stringify(error));
    if (!last || args.maxAgeMs === undefined || Date.now() - last.at > args.maxAgeMs) {
      swept += 1;
      last = { at: Date.now(), body: new Promise((r) => setTimeout(r, 50, `{"statuses":[]}`)) };
    }
    res.end(await last.body);
  });
});

/** One session's child; resolves with a function that sends it an op. */
function child(env = {}) {
  const [cmd, ...args] = serveArgv();
  const kid = spawn(cmd, args, {
    env: {
      PATH: join(root, "bin"),
      HOME: root,
      TMPDIR: root,
      WERKMEISTER_CORE_PATH: join(root, "node_modules", "werkmeister-core", "package.json"),
      STUB_SWEEPS: sweeps,
      STUB_DAEMON: `http://127.0.0.1:${daemon.address()?.port ?? 1}`,
      ...env,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  kids.push(kid);
  return new Promise((resolve, reject) => {
    kid.on("exit", (code) => reject(new Error(`core child exited ${code}`)));
    kid.stdout.once("data", (line) => {
      const { sock } = JSON.parse(line);
      resolve(
        (op, args = {}) =>
          new Promise((done, fail) => {
            const req = request({ socketPath: sock, path: "/op", method: "POST" }, async (res) => {
              let b = "";
              for await (const c of res) b += c;
              done(JSON.parse(b));
            });
            req.on("error", fail);
            req.end(JSON.stringify({ op, ...args }));
          }),
      );
    });
  });
}

before(async () => {
  const core = join(root, "node_modules", "werkmeister-core");
  const yaml = join(root, "node_modules", "yaml");
  for (const d of [core, yaml, join(root, "bin")]) mkdirSync(d, { recursive: true });
  const pkg = { name: "werkmeister-core", type: "module", exports: { "./sdk": "./sdk.mjs" } };
  writeFileSync(join(core, "package.json"), JSON.stringify(pkg));
  writeFileSync(join(core, "sdk.mjs"), SDK);
  writeFileSync(join(yaml, "package.json"), JSON.stringify({ name: "yaml", main: "index.js" }));
  writeFileSync(join(yaml, "index.js"), "module.exports = { parse: JSON.parse };\n");
  symlinkSync(process.execPath, join(root, "bin", "node"));
  writeFileSync(sweeps, "");
  await new Promise((r) => daemon.listen(0, "127.0.0.1", r));
});
after(() => {
  for (const k of kids) k.kill("SIGKILL");
  daemon.close();
  rmSync(root, { recursive: true, force: true });
});

test("seven sessions polling cost one sweep, none of it their own", {
  timeout: 30000,
}, async () => {
  const sessions = await Promise.all(Array.from({ length: 7 }, () => child()));
  for (let round = 0; round < 3; round++) {
    const replies = await Promise.all(
      sessions.map((s) => s("workspace-status", { maxAgeMs: 4000 })),
    );
    for (const r of replies) assert.deepEqual(r, { ok: true, result: { statuses: [] } });
  }
  assert.equal(asked.length, 21);
  assert.equal(swept, 1);
  // A press names no age.
  await sessions[0]("workspace-status");
  assert.deepEqual(asked.at(-1), ["status", {}]);
  assert.equal(swept, 2);
  await sessions[0]("workspace-resources", { maxAgeMs: 25000 });
  assert.deepEqual(asked.at(-1), ["resources", { maxAgeMs: 25000 }]);
  assert.deepEqual(own(), []);
});

test("with Docker or the daemon away a child sweeps for itself, and the rows carry why", {
  timeout: 30000,
}, async (t) => {
  const s = await child();
  error = { error: "Can't reach the Docker engine", code: "DOCKER_UNREACHABLE" };
  t.after(() => {
    error = null;
  });
  const r = await s("workspace-status", { maxAgeMs: 4000 });
  assert.match(r.result.engineError, /Docker engine/);
  assert.deepEqual(own(), ["status"]);
  const alone = await child({ STUB_DAEMON: "http://127.0.0.1:1" });
  assert.match((await alone("workspace-status", { maxAgeMs: 4000 })).result.engineError, /Docker/);
  assert.equal((await alone("workspace-resources", { maxAgeMs: 25000 })).result.host, "own");
  assert.deepEqual(own(), ["status", "resources"]);
});

test("any other failure is shown, not swept around; a core with no callTool reads by itself", {
  timeout: 30000,
}, async (t) => {
  error = { error: "did not answer in time", code: "DAEMON_TIMEOUT" };
  t.after(() => {
    error = null;
  });
  const s = await child();
  assert.deepEqual(await s("workspace-status", { maxAgeMs: 4000 }), {
    ok: false,
    error: "did not answer in time",
  });
  assert.deepEqual(own(), []);
  const old = await child({ STUB_OLD: "1" });
  assert.equal((await old("workspace-status", { maxAgeMs: 4000 })).ok, true);
  assert.deepEqual(own(), ["status"]);
});
