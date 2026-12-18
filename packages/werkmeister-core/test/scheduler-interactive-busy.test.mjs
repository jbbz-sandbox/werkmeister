// SW-1490: a workspace in an interactive run keeps its containers between stage steps. A live turn is busy
// whatever another session record's old ask says, and a person's question under STARVE_MS is too; past it,
// a workspace waiting on a person yields its room to a gate's start.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const holder = {
  feature: "holder",
  workspace: "holder",
  startedAt: "2026-11-13T00:00:00Z",
  memory: 0,
  nanoCpus: 7e9,
};

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const asked = (min) => ({
  status: "busy",
  at: ago(min),
  last: ago(min),
  ask: { kind: "question", what: "Approve?", at: ago(min) },
});
const turn = () => ({ status: "busy", at: ago(0), last: ago(0) });

/** The holder's lease with these session records; *autonomous* marks an agent's workspace. */
async function leaseWith(records, autonomous = false) {
  let lease;
  await withFixtureWorkspace(
    async (fx) => {
      const ws = path.join(fx.root, "ws", "holder");
      const dir = path.join(ws, ".werkmeister", "sessions");
      fs.mkdirSync(dir, { recursive: true });
      for (const [id, body] of Object.entries(records))
        fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(body));
      if (autonomous)
        fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "autonomous: true\n");
      const { runningLeases } = await import("../dist/lifecycle.js");
      lease = runningLeases().find((l) => l.feature === "holder");
    },
    { containers: [holder], config: { budget: { cpus: 10 } } },
  );
  return lease;
}

test("a person's workspace with a live turn ranks as a person's, whatever another record's old ask says (SW-1490)", async () => {
  assert.equal((await leaseWith({ live: turn(), closed: asked(120) })).rank, "person");
});

test("an autonomous workspace with a live turn ranks working, whatever another record's old ask says (SW-1490)", async () => {
  assert.equal((await leaseWith({ live: turn(), closed: asked(120) }, true)).rank, "working");
});

test("a person's question under STARVE_MS keeps its workspace a person's; past it, it waits on a person (SW-1490)", async () => {
  assert.equal((await leaseWith({ s1: asked(1) })).rank, "person");
  assert.equal((await leaseWith({ s1: asked(6) })).rank, "human-check");
});

test("an autonomous workspace's question gets no grace: it waits on a person at once (SW-1490)", async () => {
  assert.equal((await leaseWith({ s1: asked(1) }, true)).rank, "human-check");
});

test("a gate's start takes the room of a person's workspace waiting on a person past STARVE_MS (SW-1490)", async () => {
  const { admit } = await import("../dist/scheduler.js");
  const lease = await leaseWith({ s1: asked(6) });
  const req = { feature: "mine", cost: { memory: 0, cpus: 4 }, byPerson: true, services: ["api"] };
  const budget = { memory: 8 * 2 ** 30, cpus: 10, preempt: true };
  assert.deepEqual(admit(budget, [lease], [], { ...req, gate: true }), {
    kind: "preempt",
    victims: ["holder"],
  });
});

test("the idle reaper keeps a workspace with a live turn while others queue, beside an old ask (SW-1490)", async () => {
  const { idleFeatures } = await import("../dist/lifecycle.js");
  const now = Date.now();
  const running = [
    { ...holder, workspace: "/ws/holder", startedAt: [0], cpus: 7, execs: 0, services: [] },
  ];
  const sessions = () => [
    { status: "busy", statusUpdatedAt: now - 60_000 },
    { status: "busy", statusUpdatedAt: now - 120 * 60_000, asking: true },
  ];
  assert.deepEqual(
    idleFeatures({ minutes: 30, now, running, sessions, queued: true, lastExec: () => null }),
    [],
  );
});

test("a queued up's note does not say only a person can free a holder whose question is under STARVE_MS (SW-1490)", async () => {
  const { capacityWait } = await import("../dist/lifecycle.js");
  await withFixtureWorkspace(
    async () => {
      const note = await capacityWait("mine", 1, true, { cpus: 1, memory: 0 });
      assert.match(note, /holder \(7 CPUs, 0\.0 GiB, a person's workspace\)/);
      assert.doesNotMatch(note, /Only a person can free room/);
    },
    { containers: [{ ...holder, asking: true }], config: { budget: { cpus: 7 } } },
  );
});
