// SW-1612: a change in a container, a stage folder or a session record reaches the event stream
// within 2 s, on that workspace's channel only. Docker is a fake Engine on a unix socket.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  pinWerkmeisterRoot,
  useDockerEngine,
  writeSessionState,
} from "../../packages/werkmeister-core/test/fixtures.mjs";
import { createEventHub } from "./dist/event_hub.js";
import { watchWorkspaces } from "./dist/workspace_watch.js";

pinWerkmeisterRoot();
useDockerEngine();

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ws-watch-")));
const root = path.join(tmp, "ws");
const sock = path.join(tmp, "docker.sock");
const engine = { state: "running", listings: 0, up: true, events: new Set() };

const container = () => ({
  Id: "a-api",
  Names: ["/a-api"],
  State: engine.state,
  Status: engine.state === "running" ? "Up 1 minute" : "Exited (0)",
  Ports: [],
  Labels: {
    "com.docker.compose.project": "werkmeister-a",
    "com.docker.compose.service": "api",
    "com.docker.compose.container-number": "1",
  },
});

const docker = http.createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname.replace(/^\/v[\d.]+/, "");
  const json = (b) =>
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(b));
  if (!engine.up) return res.writeHead(500).end(JSON.stringify({ message: "engine is down" }));
  if (p === "/events") {
    res.writeHead(200).flushHeaders();
    engine.events.add(res);
    res.on("close", () => engine.events.delete(res));
    return;
  }
  if (p === "/containers/json") {
    engine.listings += 1;
    return json([container()]);
  }
  if (/^\/containers\/[^/]+\/json$/.test(p))
    return json({ Config: {}, State: { Status: engine.state } });
  res.writeHead(404).end("{}");
});

const env = {
  WERKMEISTER_CONFIG_FILE: path.join(tmp, "reg", "config.yaml"),
  WERKMEISTER_FIXTURE: "1",
  DOCKER_HOST: `unix://${sock}`,
};
const saved = {};
const hub = createEventHub();
const got = [];
let leave;
let snapshot;

before(async () => {
  fs.mkdirSync(path.join(tmp, "reg"));
  fs.writeFileSync(env.WERKMEISTER_CONFIG_FILE, `version: 1\npaths:\n  workspaces_root: ${root}\n`);
  fs.writeFileSync(path.join(tmp, "reg", "services.yaml"), "services: {}\n");
  fs.writeFileSync(
    path.join(tmp, "reg", "ports.yaml"),
    "feature_slots:\n  count: 4\n  base_port: 11100\n  ports_per_slot: 20\n",
  );
  for (const name of ["a", "b"]) {
    fs.mkdirSync(path.join(root, name, "stages", "01_research", "output"), { recursive: true });
    fs.mkdirSync(path.join(root, name, ".werkmeister", "sessions"), { recursive: true });
    fs.writeFileSync(path.join(root, name, ".werkmeister", "workspace.yml"), `feature: ${name}\n`);
  }
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  await new Promise((r) => docker.listen(sock, r));
  hub.source(() => watchWorkspaces(hub));
  snapshot = await new Promise((resolve) => {
    leave = hub.subscribe({ snapshot: resolve, action: (e) => got.push({ ...e, at: Date.now() }) });
  });
});

after(() => {
  leave?.();
  docker.close();
  docker.closeAllConnections();
  for (const [k, v] of Object.entries(saved))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Makes *change*, waits for the first event *match* accepts and returns all that came with it. */
async function pushed(change, match) {
  // Past the gap the last sweep left, so each change is timed on its own.
  await sleep(1100);
  got.length = 0;
  const t = Date.now();
  change();
  while (!got.some(match)) {
    assert.ok(Date.now() - t < 10_000, `no event: ${JSON.stringify(got)}`);
    await sleep(20);
  }
  const ms = got.find(match).at - t;
  assert.ok(ms < 2000, `took ${ms} ms`);
  return got.slice();
}

const dockerEvent = (status) => {
  for (const res of engine.events) res.write(`${JSON.stringify({ status, Type: "container" })}\n`);
};
const only = (events, channel) =>
  assert.deepEqual([...new Set(events.map((e) => e.channel))], [channel]);

test("the snapshot has every workspace and the infra, without the age that changes on each read", () => {
  assert.deepEqual(snapshot.map((e) => `${e.channel} ${e.type}`).sort(), [
    "daemon:/ infra/status",
    "workspace:/a workspace/status",
    "workspace:/b workspace/status",
  ]);
  const a = snapshot.find((e) => e.channel === "workspace:/a").value;
  assert.equal(a.status.state, "up");
  assert.equal(a.lifecycle.state, "working");
  assert.deepEqual(a.outputs, []);
  assert.equal(a.status.workspaceState.oldestNeedMs, null);
});

test("a container stop and start", async () => {
  for (const [state, status, shown] of [
    ["exited", "die", "stopped"],
    ["running", "start", "up"],
  ])
    only(
      await pushed(
        () => {
          engine.state = state;
          dockerEvent(status);
        },
        (e) => e.value.status?.state === shown,
      ),
      "workspace:/a",
    );
});

test("a stage's first output", async () => {
  const file = path.join(root, "b", "stages", "01_research", "output", "decisions.md");
  only(
    await pushed(
      () => fs.writeFileSync(file, "status: proposed\n"),
      (e) => e.value.outputs?.[0]?.proposed === true,
    ),
    "workspace:/b",
  );
});

test("a prompt, then a permission request", async () => {
  const agent = (id) => (e) => e.value.status?.workspaceState.agent.id === id;
  only(
    await pushed(() => writeSessionState(path.join(root, "b"), "working"), agent("working")),
    "workspace:/b",
  );
  only(
    await pushed(() => writeSessionState(path.join(root, "b"), "needs-you"), agent("needs-you")),
    "workspace:/b",
  );
});

test("a new workspace appears and a removed one goes, its folders watched and let go", async () => {
  const c = path.join(root, "c");
  await pushed(
    () => fs.mkdirSync(path.join(c, ".werkmeister", "sessions"), { recursive: true }),
    (e) => e.channel === "workspace:/c" && e.value !== null,
  );
  await pushed(
    () => writeSessionState(c, "working"),
    (e) => e.channel === "workspace:/c" && e.value.status.workspaceState.agent.id === "working",
  );
  only(
    await pushed(
      () => fs.rmSync(c, { recursive: true }),
      (e) => e.channel === "workspace:/c" && e.value === null,
    ),
    "workspace:/c",
  );
});

test("a burst costs one sweep, and a quiet second costs none", async () => {
  await sleep(1500);
  const before = engine.listings;
  await sleep(1500);
  assert.equal(engine.listings, before, "a sweep must not set itself off");
  for (let i = 0; i < 20; i++) dockerEvent("start");
  await sleep(1500);
  assert.equal(engine.listings, before + 1);
});

test("Docker going away is one error with the rows kept, and clears once it is back", async () => {
  const error = (e) => e.type === "status/error";
  const down = await pushed(
    () => {
      engine.up = false;
      for (const res of engine.events) res.destroy();
    },
    (e) => error(e) && e.value,
  );
  assert.equal(down.find(error).value.code, "DOCKER_UNREACHABLE");
  assert.equal(down.find((e) => e.channel === "workspace:/a").value.status.state, "unknown");
  got.length = 0;
  engine.up = true;
  const t = Date.now();
  while (!got.some((e) => error(e) && e.value === null)) {
    assert.ok(Date.now() - t < 10_000, "Docker's return was never seen");
    await sleep(50);
  }
});

test("the last client leaving stops the watches and the Docker stream", async () => {
  leave();
  leave = undefined;
  await sleep(300);
  assert.equal(engine.events.size, 0);
  const before = engine.listings;
  fs.writeFileSync(path.join(root, "a", ".werkmeister", "x"), "x");
  await sleep(1500);
  assert.equal(engine.listings, before);
});
