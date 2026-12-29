// SW-1652: the fake docker and the fake Engine show what `compose up`, `stop` and `compose down` left.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { docker } from "../dist/docker.js";
import { startFakeEngine, stopContainers, writeFakes } from "../dist/fixture_fakes.js";
import { useDockerEngine } from "./fixtures.mjs";

useDockerEngine();

const COMPOSE = `name: werkmeister-demo
services:

  app-install:
    container_name: demo-app-install
    labels:
      com.werkmeister.role: "setup"

  db:
    container_name: demo-db
    labels:
      com.werkmeister.role: "app"

  lib:
    container_name: demo-lib
    labels:
      com.werkmeister.role: "app"
    depends_on:
      app-install:
        condition: service_completed_successfully
      db:
        condition: service_healthy
    deploy:
      resources:
        limits:
          cpus: "1.5"
          memory: 2G
        reservations:
          memory: 512M

  tool:
    container_name: demo-tool
    labels:
      com.werkmeister.role: "app"
    profiles: ["on-demand"]
    deploy:
      resources:
        limits:
          cpus: "2.0"
        reservations:
          memory: 1G
networks:
  lib:
    name: not-a-service
`.replaceAll(
  "    labels:\n",
  '    labels:\n      com.werkmeister.feature: "demo"\n      com.werkmeister.slot: "2"\n',
);

/** Fakes over a folder holding COMPOSE, and what the gate's `ps` and the scheduler's `inspect` print. */
function world(t, seed = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "docker-state-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "compose.yml");
  fs.writeFileSync(file, COMPOSE);
  const bin = path.join(dir, "bin");
  const f = writeFakes(bin, seed);
  const run = (...args) => {
    const r = spawnSync(f.docker, args, { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.split("\n").filter(Boolean);
  };
  return {
    dir,
    bin,
    log: f.dockerLog,
    run,
    compose: (...args) => run("compose", "-f", file, "-p", "werkmeister-demo", ...args),
    names: () => run("ps", "--format", "{{.Names}}\t{{.State}}").map((l) => l.split("\t")[0]),
    priced: () =>
      run("inspect", "--format", "{{.HostConfig.NanoCPUs}}").map((l) => {
        const [feature, workdir, started, memory, cpus, execs, service] = l.split("\t");
        assert.ok(Date.parse(started) > 0, started);
        return { feature, workdir, memory, cpus, execs, service };
      }),
  };
}

test("compose up runs a service and what it depends on, priced from compose.yml; its setup has exited", (t) => {
  const w = world(t);
  w.compose("up", "-d", "--wait", "lib");
  assert.deepEqual(w.names().sort(), ["demo-db", "demo-lib"]);
  assert.deepEqual(
    w.priced().find((c) => c.service === "lib"),
    {
      feature: "demo",
      workdir: w.dir,
      memory: String(512 * 2 ** 20),
      cpus: "1500000000",
      execs: "0",
      service: "lib",
    },
  );
  assert.equal(w.run("ps", "-q", "--filter", "label=com.werkmeister.feature").length, 2);
  w.compose("up", "-d", "--wait", "lib");
  assert.equal(w.names().length, 2, "a second up starts nothing twice");
});

test("--no-deps starts the service alone, and a plain up only what is behind no profile", (t) => {
  const alone = world(t);
  alone.compose("up", "-d", "--wait", "--no-deps", "tool");
  assert.deepEqual(alone.names(), ["demo-tool"]);
  const all = world(t);
  all.compose("up", "--build", "--no-start");
  assert.deepEqual(all.names(), []);
  all.compose("up", "-d", "--build", "--remove-orphans");
  assert.deepEqual(all.names().sort(), ["demo-db", "demo-lib"]);
});

test("a stopped container is no longer running, for the gate and the scheduler; down removes the rest", (t) => {
  const w = world(t);
  w.compose("up", "-d", "--wait", "--no-deps", "lib", "tool");
  w.run("stop", "demo-lib");
  assert.deepEqual(w.names(), ["demo-tool"]);
  assert.deepEqual(
    w.priced().map((c) => c.service),
    ["tool"],
  );
  w.compose("--profile", "*", "down", "--remove-orphans");
  assert.deepEqual(w.names(), []);
  assert.deepEqual(w.priced(), []);
});

test("down removes a container seeded by name alone, and no other feature's", (t) => {
  const w = world(t, { running: ["demo-lib", "holder-lib"] });
  w.compose("down");
  assert.deepEqual(w.names(), ["holder-lib"]);
});

test("another feature's container stays when this one's stops", (t) => {
  const holder = "holder\t/ws/holder\t2026-11-13T00:00:00Z\t0\t6000000000\t0";
  const w = world(t, { containers: [holder] });
  w.compose("up", "-d", "--no-deps", "lib");
  w.run("stop", "demo-lib");
  assert.deepEqual(
    w.priced().map((c) => c.feature),
    ["holder"],
  );
});

test("the fake Engine lists the same containers, an exited one too, and its stop reaches the fake docker", async (t) => {
  const w = world(t);
  const sock = fs.mkdtempSync(path.join(os.tmpdir(), "docker-state-sock-"));
  const engine = await startFakeEngine(path.join(sock, "e.sock"), "demo", w.bin);
  const prev = process.env.DOCKER_HOST;
  process.env.DOCKER_HOST = engine.url;
  try {
    const states = async (all) =>
      Object.fromEntries(
        (await docker().listContainers({ all })).map((c) => [c.Names[0].slice(1), c.State]),
      );
    assert.deepEqual(await states(true), {});
    w.compose("up", "-d", "--wait", "lib");
    assert.deepEqual(await states(false), { "demo-db": "running", "demo-lib": "running" });
    const setup = (await docker().listContainers({ all: true })).find((c) =>
      c.Names.includes("/demo-app-install"),
    );
    assert.equal(setup.Status.slice(0, 10), "Exited (0)");
    assert.equal(setup.Labels["com.werkmeister.role"], "setup");
    assert.equal(setup.Labels["com.werkmeister.slot"], "2");
    await docker().getContainer("demo-lib").stop();
    assert.deepEqual(w.names(), ["demo-db"]);
    assert.equal((await states(true))["demo-lib"], "exited");
    stopContainers(w.log, "demo");
    assert.deepEqual(await states(false), {});
  } finally {
    if (prev === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = prev;
    await engine.close();
    fs.rmSync(sock, { recursive: true, force: true });
  }
});
