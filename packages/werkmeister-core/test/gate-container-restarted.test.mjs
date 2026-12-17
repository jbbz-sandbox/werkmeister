// SW-1435: a container that Docker restarted (or something recreated) while a gate row ran reads `running`
// again, so the lost exec ("No such exec instance") landed as the change's failure instead of a rerun.

import assert from "node:assert/strict";
import { test } from "node:test";

import { clean, DIFF_API, deps, gate, icmWorkspace, stubRun } from "./gate-helpers.mjs";

const LOST_EXEC = {
  code: 1,
  stderr: "Error response from daemon: No such exec instance: 327b5f0a",
};

/**
 * A gate whose rows all end with *exec*, while `docker inspect` of feat-api answers *state* for any format
 * that asks State.Status (with StartedAt appended when the format asks for it too), or fails when *state* is null.
 */
async function gateWith({ state, startedAt, exec, startedBefore = BEFORE }) {
  const ws = icmWorkspace();
  try {
    const r = stubRun([
      [/^docker ps/, { stdout: "feat-api\trunning\nfeat-lib\trunning\n" }],
      DIFF_API,
      [/^docker exec/, exec],
    ]);
    const run = async (bin, args, ...rest) => {
      const fmt = args[0] === "inspect" && args[1] === "-f" ? args[2] : "";
      // The row's own pre-exec read: the start time the container had when the row began.
      if (bin === "docker" && /State\.Paused/.test(fmt))
        return { code: 0, stdout: `false ${startedBefore}\n`, stderr: "" };
      if (bin === "docker" && /State\.Status/.test(fmt) && args.at(-1) === "feat-api") {
        r.calls.push(["docker", ...args].join(" "));
        if (state === null) return { code: 1, stdout: "", stderr: "Error: No such object" };
        const out = /StartedAt/.test(fmt) ? `${state} ${startedAt}` : state;
        return { code: 0, stdout: `${out}\n`, stderr: "" };
      }
      return r.run(bin, args, ...rest);
    };
    return await gate(ws, { ...deps([]), run, calls: r.calls });
  } finally {
    clean(ws);
  }
}

const after = () => new Date(Date.now() + 60_000).toISOString();
const BEFORE = "2026-11-21T18:35:15.000000000Z";
const restartedRow = (g) => g.checks.find((c) => /restarted while this row ran/.test(c.detail));

test("runGate: a container restarted during a row names the restart and asks for a rerun, exit 75 (SW-1435)", async () => {
  const g = await gateWith({ state: "running", startedAt: after(), exec: LOST_EXEC });
  const row = restartedRow(g);
  assert.ok(row, JSON.stringify(g.checks));
  assert.equal(row.retry, true);
  assert.match(row.detail, /feat-api restarted while this row ran: .*rerun `werkmeister pr open`/s);
  assert.equal(g.ok, false);
  assert.equal(g.retry, true, "the change didn't fail");
});

test("runGate: a container running since before the row keeps a real failure red (SW-1435)", async () => {
  const g = await gateWith({
    state: "running",
    startedAt: BEFORE,
    exec: { code: 1, stdout: "not ok 1 - api works\n" },
  });
  assert.equal(g.ok, false);
  assert.equal(restartedRow(g), undefined, JSON.stringify(g.checks));
  assert.notEqual(g.retry, true, "a real failure is the change's");
});

test("runGate: a Docker VM clock ahead of the host's is no restart: StartedAt is compared, not timed (SW-1435)", async () => {
  const ahead = after();
  const g = await gateWith({
    state: "running",
    startedAt: ahead,
    startedBefore: ahead,
    exec: { code: 1, stdout: "not ok 1 - api works\n" },
  });
  assert.equal(g.ok, false);
  assert.equal(restartedRow(g), undefined, JSON.stringify(g.checks));
  assert.notEqual(g.retry, true);
});

test("runGate: a container that stopped during a row keeps the SW-998 stop text (SW-1435)", async () => {
  const g = await gateWith({ state: "exited", startedAt: BEFORE, exec: LOST_EXEC });
  const row = g.checks.find((c) => /stopped while this row ran/.test(c.detail));
  assert.equal(row?.retry, true, JSON.stringify(g.checks));
  assert.equal(g.retry, true);
});

test("runGate: an inspect that fails never reads as a restart (SW-1435)", async () => {
  const g = await gateWith({
    state: null,
    startedAt: after(),
    exec: { code: 1, stdout: "not ok 1 - api works\n" },
  });
  assert.equal(g.ok, false);
  assert.equal(restartedRow(g), undefined, JSON.stringify(g.checks));
  assert.notEqual(g.retry, true);
});
