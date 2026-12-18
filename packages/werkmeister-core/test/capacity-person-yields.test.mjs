// SW-1488: a holder waiting on a person gives up its room to a start that needs it, instead of the start
// failing NO_CAPACITY at once ("only a person can free the room") until a person goes and frees it.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { runningLeases } from "../dist/lifecycle.js";
import { admit, blockedOnPerson } from "../dist/scheduler.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const ago = (min) => new Date(Date.now() - min * 60_000);

/** A person's workspace whose session asked *askedMin* ago; its gate beat `last-exec` *beatMin* ago, if set. */
async function withHolder(fn, { askedMin, beatMin, execs = 0, paused = false }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yields-"));
  try {
    await withSandboxHome(async () => {
      const ws = path.join(home, "holder");
      fs.mkdirSync(path.join(ws, ".werkmeister", "sessions"), { recursive: true });
      const at = ago(askedMin).toISOString();
      fs.writeFileSync(
        path.join(ws, ".werkmeister", "sessions", "s1.json"),
        JSON.stringify({ status: "busy", at, last: at, ask: { kind: "question", what: "?", at } }),
      );
      if (beatMin !== undefined) {
        const marker = path.join(ws, ".werkmeister", "last-exec");
        fs.writeFileSync(marker, "");
        fs.utimesSync(marker, ago(beatMin), ago(beatMin));
      }
      if (paused)
        fs.writeFileSync(
          path.join(ws, ".werkmeister", "paused.json"),
          JSON.stringify({ at: ago(1).toISOString(), containers: [], was_working: false }),
        );
      // sw-1434-gate-group's shape: 7 of the budget's 10 CPUs.
      const run = (cmd) =>
        cmd[1] === "ps"
          ? { status: 0, stdout: "id1\n" }
          : { status: 0, stdout: `holder\t${ws}\t2026-10-29T10:00:00Z\t0\t7000000000\t${execs}` };
      await fn(() => runningLeases(run));
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const budget = { memory: 8 * 2 ** 30, cpus: 10, preempt: true };
// A gate's start of 4 CPUs: it fits only if the holder leaves. Both an agent's and a person's.
const starts = [false, true].map((byPerson) => ({
  feature: "mine",
  cost: { memory: 0, cpus: 4 },
  byPerson,
  services: ["api"],
  gate: true,
}));

/** What each start gets against the holder now, and whether only a person could free it. */
function decide(leases) {
  const running = leases();
  return starts.map((req) => ({
    kind: admit(budget, running, [], req).kind,
    blocked: blockedOnPerson(budget, running, "mine", req.cost).length,
  }));
}

const each = (kind) => starts.map(() => ({ kind, blocked: 0 }));

test("a holder waiting on a person whose gate ended 10 min ago is no run in flight: it yields at once (SW-1488)", async () => {
  await withHolder(
    (leases) => {
      assert.equal(leases()[0].busy, false);
      assert.deepEqual(decide(leases), each("preempt"));
    },
    { askedMin: 6, beatMin: 10 },
  );
});

test("a holder waiting on a person past STARVE_MS yields even with a docker exec running (SW-1488)", async () => {
  await withHolder((leases) => assert.deepEqual(decide(leases), each("preempt")), {
    askedMin: 6,
    execs: 1,
  });
});

test("a holder's exec inside STARVE_MS of its question holds the room: the start waits, it does not fail (SW-1488)", async () => {
  await withHolder((leases) => assert.deepEqual(decide(leases), each("wait")), {
    askedMin: 4,
    execs: 1,
  });
});

test("a holder waiting on a person whose gate beat 1 min ago is kept; 3 min ago, it yields (SW-1488)", async () => {
  await withHolder((leases) => assert.deepEqual(decide(leases), each("wait")), {
    askedMin: 6,
    beatMin: 1,
  });
  await withHolder((leases) => assert.deepEqual(decide(leases), each("preempt")), {
    askedMin: 6,
    beatMin: 3,
  });
});

test("a paused holder waiting on a person is still the one only a person can free (SW-1147, SW-1488)", async () => {
  await withHolder(
    (leases) =>
      assert.deepEqual(
        decide(leases),
        starts.map(() => ({ kind: "wait", blocked: 1 })),
      ),
    { askedMin: 6, paused: true },
  );
});
