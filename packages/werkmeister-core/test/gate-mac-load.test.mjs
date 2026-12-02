// SW-1361: on macOS the Docker VM's load stayed ~4 while the Mac sat at ~150, and the gate's test row
// ran into it and failed three timing tests. The row waits on the Mac's own load.

import assert from "node:assert/strict";
import { test } from "node:test";

import { readPrFiles, runGate } from "../dist/pr_lifecycle.js";
import { withReporter } from "../dist/reporter.js";
import { waitForMacLoad } from "../dist/scheduler_state.js";
import { withSandboxHome } from "./fixtures.mjs";
import { API_EXEC, answer, clean, DIFF_API, deps, gate, icmWorkspace } from "./gate-helpers.mjs";

/** Run *fn* with process.platform reading *platform*; execCheck reads it directly. */
async function onPlatform(platform, fn) {
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...real, value: platform });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, "platform", real);
  }
}

const reading = (l) => ({ load: [l, l, l], cores: 4 });

/** A Mac reading *macs* in turn (the last repeats) while its Docker VM reads *vm*; counts the waits. */
function macHost(macs, vm) {
  const slept = [];
  const seq = [macs].flat();
  let i = 0;
  return {
    slept,
    hostLoad: () => reading(seq[Math.min(i++, seq.length - 1)]),
    vmLoad: async () => reading(vm),
    sleep: async (ms) => {
      slept.push(ms);
    },
  };
}

const testExecs = (d) => d.calls.filter((c) => API_EXEC.test(c)).length;

// 1000: over budget.host_load_mac's default 4 × 4 cores; the VM's 0.5 is under every limit.
const BUSY = 1000;

test("runGate on macOS: a busy Mac with an idle Docker VM holds the test row back and asks for a rerun (SW-1361)", async () => {
  const ws = icmWorkspace();
  try {
    const host = macHost(BUSY, 0.5);
    const d = answer(deps([DIFF_API], host), API_EXEC, [{ code: 0 }]);
    const g = await onPlatform("darwin", () => gate(ws, d));
    assert.equal(testExecs(d), 0, "the test row ran at Mac load 1000");
    // Past the bound: 10 min of 15 s polls, then the row is not run.
    assert.deepEqual(host.slept, Array(40).fill(15_000));
    assert.equal(g.retry, true);
    const row = g.checks.find((c) => !c.ok);
    assert.equal(
      row.detail,
      "not run: Mac load 1000.0 still over 16 (budget.host_load_mac) after 10 min: rerun",
    );
  } finally {
    clean(ws);
  }
});

test("runGate on macOS: a quiet Mac runs the test row with no wait (SW-1361)", async () => {
  const ws = icmWorkspace();
  try {
    const host = macHost(0.5, 0.5);
    const d = answer(deps([DIFF_API], host), API_EXEC, [{ code: 0 }]);
    const g = await onPlatform("darwin", () => gate(ws, d));
    assert.equal(testExecs(d), 1);
    assert.deepEqual(host.slept, []);
    assert.equal(g.checks.find((c) => c.name === "test api")?.ok, true);
  } finally {
    clean(ws);
  }
});

test("runGate on macOS: the row runs once the Mac's load falls during the wait (SW-1361)", async () => {
  const ws = icmWorkspace();
  try {
    const host = macHost([BUSY, BUSY, 0.5], 0.5);
    const d = answer(deps([DIFF_API], host), API_EXEC, [{ code: 0 }]);
    const g = await onPlatform("darwin", () => gate(ws, d));
    assert.equal(testExecs(d), 1);
    assert.deepEqual(host.slept, [15_000, 15_000]);
    assert.equal(g.checks.find((c) => c.name === "test api")?.ok, true);
  } finally {
    clean(ws);
  }
});

test("runGate off macOS: the Mac-load wait never runs, whatever loadavg reads (SW-1361)", async () => {
  const ws = icmWorkspace();
  try {
    const host = macHost(BUSY, 0.5);
    const d = answer(deps([DIFF_API], host), API_EXEC, [{ code: 0 }]);
    await onPlatform("linux", () => gate(ws, d));
    assert.equal(testExecs(d), 1);
  } finally {
    clean(ws);
  }
});

test("runGate on macOS: budget.host_load_mac 0 turns the wait off (SW-1361)", async () => {
  const ws = icmWorkspace();
  try {
    const host = macHost(BUSY, 0.5);
    const d = answer(deps([DIFF_API], host), API_EXEC, [{ code: 0 }]);
    await onPlatform("darwin", () =>
      withSandboxHome(() => runGate(ws, readPrFiles(ws)[0], d), {
        config: "budget:\n  host_load_mac: 0\n",
      }),
    );
    assert.equal(testExecs(d), 1);
    assert.deepEqual(host.slept, []);
  } finally {
    clean(ws);
  }
});

test("runGate on macOS: a red row that ends under Mac load asks for a rerun, an assertion too (SW-1361)", async () => {
  const ws = icmWorkspace();
  try {
    // Quiet at the start, busy by the end: the issue's `waited_s 302` was an assertion, not a timeout.
    const host = macHost([0.5, BUSY], 0.5);
    const d = answer(deps([DIFF_API], host), API_EXEC, [
      { code: 1, stdout: "AssertionError: waited_s 302\n# fail 1\n" },
    ]);
    const g = await onPlatform("darwin", () => gate(ws, d));
    assert.equal(g.retry, true);
    const lines = g.checks.find((c) => c.name === "test api").detail.split("\n");
    assert.equal(
      lines.at(-2),
      "failed under Mac load 1000.0 (over 16, budget.host_load_mac): rerun",
    );
    assert.match(lines.at(-1), /^Mac load 1000\.0 .*; Docker VM load 0\.5 /);
  } finally {
    clean(ws);
  }
});

test("runGate on macOS: a red row under a quiet Mac stays red (SW-1361)", async () => {
  const ws = icmWorkspace();
  try {
    const host = macHost(0.5, 0.5);
    const d = answer(deps([DIFF_API], host), API_EXEC, [
      { code: 1, stdout: "AssertionError: 1 !== 2\n# fail 1\n" },
    ]);
    const g = await onPlatform("darwin", () => gate(ws, d));
    assert.notEqual(g.retry, true);
    assert.doesNotMatch(g.checks.find((c) => c.name === "test api").detail, /rerun/);
  } finally {
    clean(ws);
  }
});

// SW-1264: the wait printed one line and then nothing for up to 10 min, which read as a stalled gate.
test("waitForMacLoad: says it is still waiting each minute, with the latest load (SW-1264)", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  // The first read, then one per 15 s poll: 900 from the 3rd poll, 800 from the 7th, quiet at the 10th.
  const host = macHost([BUSY, BUSY, BUSY, 900, 900, 900, 900, 800, 800, 800, 0.5], 0.5);
  host.sleep = async (ms) => {
    host.slept.push(ms);
    t.mock.timers.tick(ms);
  };
  const lines = [];
  const r = await withSandboxHome(() =>
    withReporter({ emit: (e) => lines.push(e.msg) }, () => waitForMacLoad(host, "darwin")),
  );
  assert.equal(r.over, null);
  assert.equal(host.slept.length, 10);
  assert.deepEqual(lines.slice(1), [
    "still waiting for Mac load 900.0 to fall to 16 (budget.host_load_mac) before the test row: 1 min so far, up to 9 min left",
    "still waiting for Mac load 800.0 to fall to 16 (budget.host_load_mac) before the test row: 2 min so far, up to 8 min left",
  ]);
  t.mock.timers.tick(180_000);
  assert.equal(lines.length, 3, "no line once the wait is over");
});

test("waitForMacLoad: a quiet Mac prints nothing, now or later (SW-1264)", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const lines = [];
  await withSandboxHome(() =>
    withReporter({ emit: (e) => lines.push(e.msg) }, () =>
      waitForMacLoad(macHost(0.5, 0.5), "darwin"),
    ),
  );
  t.mock.timers.tick(180_000);
  assert.deepEqual(lines, []);
});
