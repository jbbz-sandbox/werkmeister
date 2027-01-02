// SW-1763: the daemon's check of the wave starts runs inside the restart guard, one at a time, and outlives an error.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

process.env.WERKMEISTER_DAEMON_STARTS_MS = "20";
const { startSchedulerTimers } = await import("./dist/scheduler_timers.js");

test("one check at a time, each tracked; a failed one is reported and the next still runs", async () => {
  const checks = [];
  const errors = [];
  // Stands in for the check, so nothing reads a list.
  const guard = { track: () => new Promise((_, reject) => checks.push(reject)) };
  startSchedulerTimers(guard, (e) => errors.push(e.message));
  const until = async (n) => {
    for (let i = 0; checks.length < n; i++) {
      assert.ok(i < 500, `${checks.length} checks, wanted ${n}`);
      await sleep(10);
    }
  };
  await until(1);
  await sleep(200);
  assert.equal(checks.length, 1, "no second check while the first runs");
  checks[0](new Error("boom"));
  await until(2);
  assert.deepEqual(errors, ["boom"]);
});
