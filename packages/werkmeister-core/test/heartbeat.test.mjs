// SW-1264: a line a minute while the gate waits or runs a row, so a redirected log doesn't read as a stall.

import assert from "node:assert/strict";
import { test } from "node:test";

import { elapsedText, HEARTBEAT_MS, heartbeatMs, startHeartbeat } from "../dist/heartbeat.js";
import { withReporter } from "../dist/reporter.js";

test("startHeartbeat: an info line each interval, with the time since it started, none after stop", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const events = [];
  // Ticked inside the reporter's scope, as the waits' own sleeps tick: a mocked timer runs its callback in
  // the ticker's context. The real timer keeping the reporter is the built-CLI test's (pr_gate_heartbeat).
  await withReporter({ emit: (e) => events.push(e) }, async () => {
    const stop = startHeartbeat((ms) => `still waiting: ${elapsedText(ms)} so far`);
    // A minute at a time: one big tick moves the mocked clock to its end before any callback runs.
    for (let i = 0; i < 3; i++) t.mock.timers.tick(60_000);
    stop();
    for (let i = 0; i < 3; i++) t.mock.timers.tick(60_000);
  });
  assert.deepEqual(events, [
    { level: "info", msg: "still waiting: 1 min so far" },
    { level: "info", msg: "still waiting: 2 min so far" },
    { level: "info", msg: "still waiting: 3 min so far" },
  ]);
});

test("heartbeatMs: 60 s, shortened by WERKMEISTER_HEARTBEAT_MS only in a fixture run", (t) => {
  const set = (vars) => {
    for (const k of ["WERKMEISTER_FIXTURE", "WERKMEISTER_HEARTBEAT_MS"]) {
      const prev = process.env[k];
      t.after(() => {
        if (prev === undefined) delete process.env[k];
        else process.env[k] = prev;
      });
      if (vars[k] === undefined) delete process.env[k];
      else process.env[k] = vars[k];
    }
  };
  set({});
  assert.equal(HEARTBEAT_MS, 60_000);
  assert.equal(heartbeatMs(), 60_000);
  set({ WERKMEISTER_HEARTBEAT_MS: "250" });
  assert.equal(heartbeatMs(), 60_000, "not a user setting");
  set({ WERKMEISTER_FIXTURE: "1", WERKMEISTER_HEARTBEAT_MS: "250" });
  assert.equal(heartbeatMs(), 250);
  set({ WERKMEISTER_FIXTURE: "1", WERKMEISTER_HEARTBEAT_MS: "soon" });
  assert.equal(heartbeatMs(), 60_000);
});

test("elapsedText: seconds under a minute, whole minutes after", () => {
  assert.equal(elapsedText(30_000), "30 s");
  assert.equal(elapsedText(60_000), "1 min");
  assert.equal(elapsedText(179_000), "2 min");
});
