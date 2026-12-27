// SW-1055: `health_endpoint: mysql` reaches every caller: the compose healthcheck of a service and a
// sidecar, the wire probe behind forwards and the gate's baseline row, and `machine detect`.
// Real servers: stages/03_implement/output/mysql-probes.log on the SW-1444 record branch.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import YAML from "yaml";

import { DATASTORES } from "../dist/fragment_detect/correlate.js";
import { composeHealthcheck, generateFeatureCompose } from "../dist/generate.js";
import { checkForwardHealth, checkWireHealth } from "../dist/k8s.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";
import { clean, DIFF_API, deps, gate, icmWorkspace, REGISTRY } from "./gate-helpers.mjs";

pinWerkmeisterRoot();

// The first bytes mysql:8 sends: length 0x4a, packet 0, protocol 10, then its version.
const GREETING = Buffer.from([0x4a, 0, 0, 0, 0x0a, ...Buffer.from("8.4.13\0")]);
// "Host is blocked", as mariadb:11 answers: packet 0, 0xff, error 1129.
const BLOCKED = Buffer.from([0x6e, 0, 0, 0, 0xff, 0x69, 0x04]);

/** Probe a server that sends *hello* on connect (null: nothing; "": hangs up); `got` is what it received. */
async function probe(hello, timeoutMs = 30_000) {
  let received;
  const got = new Promise((resolve) => {
    received = resolve;
  });
  const srv = net.createServer((sock) => {
    const chunks = [];
    sock.on("data", (c) => chunks.push(c));
    sock.on("error", () => {});
    sock.on("close", () => received(Buffer.concat(chunks)));
    if (hello === "") sock.end();
    else if (hello) sock.write(hello);
    sock.on("end", () => sock.end());
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const result = await checkWireHealth(srv.address().port, "mysql", timeoutMs);
    return { ...result, got: await got };
  } finally {
    srv.close();
  }
}

test("a MySQL greeting is healthy, and the probe answers it with a login instead of hanging up", async () => {
  const r = await probe(GREETING);
  assert.equal(r.ok, true, r.detail);
  // The header's length covers the whole rest, or the server would wait for more.
  assert.equal(r.got.readUIntLE(0, 3), r.got.length - 4);
  assert.equal(r.got[3], 1, "packet 1 follows the server's packet 0");
  assert.match(r.got.toString("latin1"), /w9r\0\0$/);
});

test("an error packet, a silent server and a hang-up are unhealthy", async () => {
  const blocked = await probe(BLOCKED);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.got.length, 0, "no login goes to a server that sent an error");
  assert.match((await probe(null, 300)).detail, /timeout/); // waits out the whole limit by design
  assert.equal((await probe("")).ok, false);
});

test("the forward probe knows the name mysql", async () => {
  const { detail } = await checkForwardHealth(1, "mysql");
  assert.doesNotMatch(detail, /unknown probe/);
});

test("the gate's baseline row probes a mysql service", async () => {
  const ws = icmWorkspace();
  try {
    const probed = [];
    const api = { ...REGISTRY.services.api, health_endpoint: "mysql" };
    const d = deps([DIFF_API], {
      services: { ...REGISTRY.services, api },
      probe: async (_port, h) => {
        probed.push(h);
        return { ok: true, detail: "mysql ok" };
      },
    });
    const row = (await gate(ws, d)).checks.find((c) => c.name === "baseline api");
    assert.deepEqual(probed, ["mysql"]);
    assert.match(row.detail, /^mysql localhost:\d+ → mysql ok$/);
  } finally {
    clean(ws);
  }
});

test("compose: a mysql service and sidecar ping with mysqladmin, or mariadb-admin where that is the tool", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "health-mysql-ws-"));
  fs.mkdirSync(path.join(ws, "demo-repo"));
  const services = `services:
  db:
    type: api
    repo: demo-repo
    port_offset: 2
    internal_port: 3307
    health_endpoint: mysql
    extra_services:
      side: { image: "mysql:8", health_endpoint: mysql }
`;
  try {
    const compose = await withSandboxHome(
      async () =>
        YAML.parse(fs.readFileSync(generateFeatureCompose("f", 1, ["db"], null, ws), "utf8")),
      { services },
    );
    const check = (s) => compose.services[s].healthcheck.test;
    assert.deepEqual(check("db"), ["CMD-SHELL", composeHealthcheck("mysql", 3307)]);
    assert.match(check("db")[1], /mysqladmin ping -h 127\.0\.0\.1 -P 3307 --silent; elif/);
    assert.match(check("db")[1], /mariadb-admin ping -h 127\.0\.0\.1 -P 3307 --silent; fi$/);
    assert.deepEqual(check("side"), ["CMD-SHELL", composeHealthcheck("mysql", 3306)]);
    // A cold mysql:8 took 41 s; `up --wait` fails on a sidecar that turns unhealthy before that.
    assert.equal(compose.services.side.healthcheck.start_period, "60s");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("machine detect proposes the mysql probe for mysql and mariadb images", () => {
  for (const image of ["mysql", "mariadb"])
    assert.deepEqual(DATASTORES[image], { health: "mysql", port: 3306 });
});
