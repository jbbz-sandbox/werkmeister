// SW-1579: a machine whose repos declare no k8s forward runs no k8s-forwards container, and
// `infra up` removes the one an earlier run left. A fake Engine on a unix socket and a logging
// `docker` stub stand in for the daemon: nothing touches the live w9r-*.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";

const dir = fs.mkdtempSync(path.join(tmpdir(), "infra-nofwd-"));
const log = path.join(dir, "calls.log");
const stub = (bin, script = "") =>
  fs.writeFileSync(path.join(dir, bin), `#!/bin/sh\necho "${bin} $*" >> "${log}"\n${script}\n`, {
    mode: 0o755,
  });
stub(
  "docker",
  'case "$*" in "rm -f "*) [ -z "$RM_FAILS" ] || { echo "rm refused" >&2; exit 1; } ;; esac',
);
stub("kubectl", "exit 1");

// Set before the imports below, which resolve the endpoint. Own process, so no restore.
const sock = path.join(dir, "docker.sock");
const homeConfig = path.join(dir, ".werkmeister", "config.yaml");
Object.assign(process.env, {
  WERKMEISTER_DOCKER_ENGINE: "1",
  DOCKER_HOST: `unix://${sock}`,
  WERKMEISTER_DOCKER_BIN: path.join(dir, "docker"),
  PATH: `${dir}:${process.env.PATH}`,
  HOME: dir,
  WERKMEISTER_CONFIG_FILE: homeConfig,
  WERKMEISTER_SERVICES_YAML: path.join(dir, "services.yaml"),
  WERKMEISTER_ROOT: path.resolve(import.meta.dirname, "..", "..", "..", "apps", "cli"),
  WERKMEISTER_ROOT_PINNED: "1",
});

const { connectK8s, ensureProxyFiles, startSharedInfra } = await import("../dist/infra.js");
const { collectingReporter, withReporter } = await import("../dist/reporter.js");

let forwarder;
let silent = false;
const server = http.createServer((req, res) => {
  if (silent) return req.socket.destroy();
  const url = new URL(req.url, "http://engine");
  req.resume();
  const json = (status, body) =>
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (!url.pathname.endsWith("/containers/json")) return json(404, { message: req.url });
  const asksForwarder = (url.searchParams.get("filters") ?? "").includes("service=k8s-forwards");
  json(
    200,
    forwarder && asksForwarder
      ? [
          {
            Id: "fwd0001",
            Names: ["/w9r-k8s-forwards"],
            State: "exited",
            Status: "Exited (0) 1 hour ago",
            Labels: {
              "com.docker.compose.project": "w9r-infra",
              "com.docker.compose.service": "k8s-forwards",
              "com.docker.compose.oneoff": "False",
            },
            Ports: [],
          },
        ]
      : [],
  );
});
await new Promise((r) => server.listen(sock, r));
after(() => {
  server.close();
  server.closeAllConnections();
  fs.rmSync(dir, { recursive: true, force: true });
});

const FORWARD = "infrastructure:\n  redis:\n    k8s_forward_port: 9050\n    internal_port: 6379\n";
beforeEach(() => {
  forwarder = true;
  delete process.env.RM_FAILS;
  fs.writeFileSync(log, "");
  fs.writeFileSync(path.join(dir, "services.yaml"), "services: {}\n");
});
const calls = () => fs.readFileSync(log, "utf8").trim().split("\n");
async function start() {
  const reporter = collectingReporter();
  const ok = await withReporter(reporter, () => startSharedInfra());
  const lines = calls();
  return {
    ok,
    text: reporter.text(),
    rm: lines.indexOf("docker rm -f w9r-k8s-forwards"),
    up: lines.findIndex((l) => l.endsWith(" up -d --build")),
  };
}

test("no forward: a leftover forwarder is removed by name before up, which still runs", async () => {
  const { ok, text, rm, up } = await start();
  assert.equal(ok, true, text);
  assert.ok(rm !== -1 && rm < up, calls().join("\n"));
  assert.match(text, /Removed w9r-k8s-forwards: no repo that is on declares a k8s forward/);
  assert.match(text, /Starting shared infrastructure \(caddy\)/);
});

test("no forward and no leftover: nothing is removed", async () => {
  forwarder = false;
  const { ok, text, rm, up } = await start();
  assert.equal(ok, true, text);
  assert.notEqual(up, -1);
  assert.equal(rm, -1);
  assert.doesNotMatch(text, /Removed/);
});

test("a removal that fails warns, and the rest of the infra still starts", async () => {
  process.env.RM_FAILS = "1";
  const { ok, text, up } = await start();
  assert.equal(ok, true, text);
  assert.notEqual(up, -1);
  assert.match(text, /Could not remove w9r-k8s-forwards .*rm refused/);
});

test("with a forward the forwarder is kept and started", async () => {
  fs.writeFileSync(path.join(dir, "services.yaml"), `services: {}\n${FORWARD}`);
  const { ok, text, rm, up } = await start();
  assert.equal(ok, true, text);
  assert.notEqual(up, -1);
  assert.equal(rm, -1);
  assert.match(text, /Starting shared infrastructure \(k8s-forwards, caddy\)/);
});

test("a scratch config with no forwards leaves the machine's forwarder alone", async () => {
  process.env.WERKMEISTER_CONFIG_FILE = path.join(dir, "scratch", "config.yaml");
  try {
    const { ok, text, rm, up } = await start();
    assert.equal(ok, true, text);
    assert.notEqual(up, -1);
    assert.equal(rm, -1);
  } finally {
    process.env.WERKMEISTER_CONFIG_FILE = homeConfig;
  }
});

test("the kubeconfig is refreshed only when there is a forward", async () => {
  fs.mkdirSync(path.dirname(homeConfig), { recursive: true });
  fs.copyFileSync(
    path.resolve(process.env.WERKMEISTER_ROOT, "src/lib/__tests__/fixtures/ports.yaml"),
    path.join(path.dirname(homeConfig), "ports.yaml"),
  );
  const kubectlCalls = async () => {
    fs.writeFileSync(log, "");
    await withReporter(collectingReporter(), () => ensureProxyFiles());
    return calls().filter((l) => l.startsWith("kubectl config view")).length;
  };
  assert.equal(await kubectlCalls(), 0);
  fs.writeFileSync(path.join(dir, "services.yaml"), `services: {}\n${FORWARD}`);
  assert.equal(await kubectlCalls(), 1);
});

test("SW-1712: with Docker silent, `infra up` keeps a Caddyfile's routes, and writes one only when there is none", async () => {
  const caddyfile = path.join(dir, ".werkmeister", "infra", "proxy", "Caddyfile");
  const prepare = async () => {
    const out = collectingReporter();
    await withReporter(out, () => ensureProxyFiles());
    assert.match(out.text(), /routes were not refreshed.*`werkmeister infra proxy-reload`/);
  };
  silent = true;
  try {
    fs.writeFileSync(caddyfile, "# another workspace's routes\n");
    await prepare();
    assert.equal(fs.readFileSync(caddyfile, "utf8"), "# another workspace's routes\n");
    fs.rmSync(caddyfile);
    await prepare();
    assert.match(fs.readFileSync(caddyfile, "utf8"), /Auto-generated Caddyfile/);
  } finally {
    silent = false;
  }
});

test("connectK8s with no forward succeeds, says so, and runs neither kubectl nor docker", async () => {
  const reporter = collectingReporter();
  assert.equal(await withReporter(reporter, () => connectK8s()), true);
  assert.match(reporter.text(), /Nothing to start: no repo that is on declares a k8s forward/);
  assert.deepEqual(calls(), [""]);
});
