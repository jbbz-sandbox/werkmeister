// SW-1654: a plain `feature up` under internal branch-cli wrote the shared Caddyfile and reloaded Caddy
// with the branch's own code; only reloadProxy checked. A temp HOME stands in for the machine's home and
// a fake Engine for w9r-caddy, so the write and the reload are the real ones.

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
let copies = 0;
const engine = http.createServer((req, res) => {
  const p = new URL(req.url, "http://engine");
  // The reload's first step; refusing it ends the reload there.
  if (p.pathname.endsWith("/containers/w9r-caddy/archive")) copies++;
  const caddy = (p.searchParams.get("filters") ?? "").includes("project=w9r-infra");
  const list = p.pathname.endsWith("/containers/json");
  res
    .writeHead(list ? 200 : 404, { "content-type": "application/json" })
    .end(JSON.stringify(list ? (caddy ? [CADDY] : []) : { message: "unhandled" }));
});

// Set for this file's own process, so nothing is put back.
let home;
let ws;
let caddyfile;
let up;
before(async () => {
  for (const v of ["WERKMEISTER_FIXTURE", "WERKMEISTER_TEMP_HOME"]) delete process.env[v];
  // `up` asks the daemon for its slot when it has a token: never the caller's real one.
  process.env.WERKMEISTER_MCP_TOKEN = "";
  process.env.WERKMEISTER_HOST = "http://127.0.0.1:65535";
  home = fs.mkdtempSync(path.join(os.tmpdir(), "up-branch-cli-"));
  process.env.HOME = home;
  const dot = path.join(home, ".werkmeister");
  // The default path, so the shared proxy isn't skipped; set, so `up` may write inside a container.
  process.env.WERKMEISTER_CONFIG_FILE = path.join(dot, "config.yaml");
  caddyfile = path.join(dot, "infra", "proxy", "Caddyfile");
  fs.mkdirSync(dot);
  fs.writeFileSync(path.join(dot, "config.yaml"), "version: 1\n");
  fs.writeFileSync(path.join(dot, "services.yaml"), "services: {}\n");
  fs.writeFileSync(
    path.join(dot, "ports.yaml"),
    "feature_slots:\n  count: 12\n  base_port: 11100\n  ports_per_slot: 20\n",
  );
  // Nothing local, so `up` starts no container and goes straight to the proxy.
  ws = path.join(home, "ws");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: mine\n");
  fs.writeFileSync(path.join(ws, ".env"), "FEATURE=mine\nWERKMEISTER_SLOT=1\nSERVICES=\n");
  fs.writeFileSync(path.join(ws, "compose.yml"), "services: {}\n");
  await new Promise((resolve) => engine.listen(0, "127.0.0.1", resolve));
  process.env.DOCKER_HOST = `tcp://127.0.0.1:${engine.address().port}`;
  ({ up } = await import("../dist/lifecycle.js"));
});
after(() => {
  engine.closeAllConnections();
  engine.close();
  fs.rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  copies = 0;
  fs.rmSync(path.dirname(caddyfile), { recursive: true, force: true });
});

test("without branch-cli a plain `feature up` writes the Caddyfile and reloads Caddy", async () => {
  delete process.env.WERKMEISTER_BRANCH_CLI;
  const result = await withReporter(collectingReporter(), () => up("mine", ws));
  assert.ok(caddyfile.startsWith(home + path.sep));
  assert.ok(fs.existsSync(caddyfile), "written under the temp HOME");
  assert.equal(copies, 1);
  assert.equal(result.caddy, "reloaded");
});

test("under branch-cli it does neither, and names the command that does (SW-1654)", async () => {
  process.env.WERKMEISTER_BRANCH_CLI = "1";
  const reporter = collectingReporter();
  const result = await withReporter(reporter, () => up("mine", ws));
  assert.equal(fs.existsSync(path.dirname(caddyfile)), false, "nothing written under infra/proxy");
  assert.equal(copies, 0);
  assert.equal(result.caddy, "skipped");
  assert.match(reporter.text(), /werkmeister infra proxy-reload/);
});
