// SW-1643: the Caddyfile now names certificate files. `caddy adapt` never opens them, and a
// failed reload restarts Caddy, so a config it can't load must stop before both. A fake
// Engine stands in for w9r-caddy.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { pinWerkmeisterRoot, useDockerEngine } from "./fixtures.mjs";

useDockerEngine();

pinWerkmeisterRoot();

const ADAPTED = { apps: { http: { servers: { srv0: { routes: [] } } } } };
const CADDY = {
  Id: "caddy0001",
  Names: ["/w9r-caddy"],
  State: "running",
  Status: "Up 1 hour",
  Labels: {
    "com.docker.compose.project": "w9r-infra",
    "com.docker.compose.service": "caddy",
    "com.docker.compose.oneoff": "False",
  },
  Ports: [],
};
let execs = [];
let validateExit = 0;

/** One frame of Docker's attach stream: 1 is stdout, 2 is stderr. */
function frame(pipe, text) {
  const body = Buffer.from(text);
  const head = Buffer.alloc(8);
  head[0] = pipe;
  head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body]);
}

const engine = http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://engine").pathname.replace(/^\/v[\d.]+/, "");
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const json = (status, body) =>
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (p === "/containers/json") return json(200, [CADDY]);
  if (p.endsWith("/archive")) return res.writeHead(200).end();
  if (p === "/containers/w9r-caddy/exec")
    return json(201, { Id: execs.push(JSON.parse(Buffer.concat(chunks)).Cmd) - 1 });
  const [, id, verb] = /^\/exec\/(\d+)\/(start|json)$/.exec(p) ?? [];
  const sub = execs[id]?.[1];
  if (verb === "json") return json(200, { ExitCode: sub === "validate" ? validateExit : 0 });
  if (verb === "start") {
    res.writeHead(200, { "content-type": "application/vnd.docker.raw-stream" });
    if (sub === "adapt") res.write(frame(1, JSON.stringify(ADAPTED)));
    if (sub === "validate" && validateExit)
      res.write(frame(2, "open /etc/caddy/certs/localhost.crt: no such file"));
    return res.end();
  }
  json(404, { message: "unhandled" });
});

// Set for this file's own process, so nothing is put back.
let reloadCaddy;
let reloadProxy;
let home;
before(async () => {
  delete process.env.WERKMEISTER_FIXTURE;
  delete process.env.WERKMEISTER_CONFIG_FILE;
  // A temp HOME is the default home here, so the reload isn't skipped.
  home = fs.mkdtempSync(path.join(os.tmpdir(), "caddy-reload-"));
  process.env.HOME = home;
  const proxy = path.join(home, ".werkmeister", "infra", "proxy");
  fs.mkdirSync(proxy, { recursive: true });
  fs.writeFileSync(path.join(proxy, "Caddyfile"), "frontend.local.werkmeister.io {}\n");
  // What the real generate step reads: a registry with nothing routed.
  fs.writeFileSync(path.join(home, ".werkmeister", "services.yaml"), "services: {}\n");
  fs.writeFileSync(
    path.join(home, ".werkmeister", "ports.yaml"),
    "slots:\n  base_port: 11100\n  ports_per_slot: 20\n",
  );
  await new Promise((resolve) => engine.listen(0, "127.0.0.1", resolve));
  process.env.DOCKER_HOST = `tcp://127.0.0.1:${engine.address().port}`;
  ({ reloadCaddy } = await import("../dist/caddy.js"));
  ({ reloadProxy } = await import("../dist/lifecycle.js"));
});
after(() => {
  engine.closeAllConnections();
  engine.close();
  fs.rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  execs = [];
});

// A new certificate leaves the Caddyfile unchanged, and Caddy skips that without --force. A
// forced reload cuts open WebSockets in every workspace, so a plain start or stop never sends it.
for (const [what, reload, force] of [
  ["`infra proxy-reload`", () => reloadProxy({ start: true }), true],
  ["a teardown", () => reloadProxy(), false],
  ["`feature up`", async () => ({ ok: await reloadCaddy() }), false],
]) {
  test(`a loadable config is validated, then reloaded; ${what}: --force ${force}`, async () => {
    validateExit = 0;
    assert.equal((await reload()).ok, true);
    assert.deepEqual(
      execs.map((c) => c[1]),
      ["adapt", "validate", "reload"],
    );
    assert.equal(execs[2].includes("--force"), force);
  });
}

test("a config Caddy can't load is neither reloaded nor restarted into, and says why", async () => {
  validateExit = 1;
  const out = collectingReporter();
  assert.equal(await withReporter(out, reloadCaddy), false);
  assert.deepEqual(
    execs.map((c) => c[1]),
    ["adapt", "validate"],
  );
  assert.doesNotMatch(out.text(), /Attempting to restart/);
  assert.match(out.text(), /localhost\.crt: no such file[\s\S]*`werkmeister infra up`/);
});
