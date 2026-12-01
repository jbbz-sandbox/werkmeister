// SW-1338: a gate test row runs under a time limit, killed in its container, and says so when it runs out.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  API_EXEC,
  answer,
  clean,
  DIFF_API,
  deps,
  failed,
  gate,
  icmWorkspace,
  REGISTRY,
  testRow,
} from "./gate-helpers.mjs";

/** deps whose `api` registry entry adds *extra*, recording each docker exec's fifth run argument. */
function withApi(extra) {
  const d = deps([DIFF_API], {
    services: { ...REGISTRY.services, api: { ...REGISTRY.services.api, ...extra } },
  });
  const run = d.run;
  d.limits = [];
  d.run = async (bin, args, cwd, env, timeoutMs) => {
    if (bin === "docker" && args[0] === "exec") d.limits.push(timeoutMs);
    return run(bin, args, cwd, env, timeoutMs);
  };
  return d;
}

test("gate: a registry test_timeout sets the test row's in-container limit and a host limit 60 s past it (SW-1338)", async () => {
  const ws = icmWorkspace();
  try {
    const d = withApi({ test_timeout: 7 });
    assert.deepEqual(failed(await gate(ws, d)), []);
    const row = d.raw.find((c) => c.includes("npm test -w api"));
    assert.match(row, / --clean-home timeout -k 10 7 sh -c npm test -w api$/);
    assert.ok(d.limits.includes(67_000), String(d.limits));
  } finally {
    clean(ws);
  }
});

test("gate: a test_timeout that is not a whole number of seconds fails the row before it runs (SW-1338)", async () => {
  const ws = icmWorkspace();
  try {
    const d = withApi({ test_timeout: "15m" });
    const row = testRow(await gate(ws, d));
    assert.equal(row.ok, false);
    assert.equal(
      row.detail,
      'test_timeout: "15m" in the registry is not a whole number of seconds ≥ 1',
    );
    assert.ok(!d.raw.some((c) => c.includes("npm test -w api")), d.raw.join("\n"));
  } finally {
    clean(ws);
  }
});

test("gate: a test row its limit killed fails naming the limit, keeping the log tail, with no rerun (SW-1338)", async () => {
  const ws = icmWorkspace();
  try {
    const d = withApi({ test_timeout: 1 });
    const answered = answer(d, API_EXEC, [{ code: 124, stdout: "line a\nline b" }]);
    const inner = answered.run;
    answered.run = async (bin, args, ...rest) => {
      // The exec returns only once its limit has run out, as `timeout` makes it.
      // Past the 1 s limit: a timer can fire ~1 ms early by Date.now(), which reads as no timeout (SW-1376).
      if (args.some((a) => a === "npm test -w api")) await new Promise((r) => setTimeout(r, 1100));
      return inner(bin, args, ...rest);
    };
    const row = testRow(await gate(ws, answered));
    assert.equal(row.ok, false);
    assert.equal(row.retry, undefined);
    assert.equal(
      row.detail.split("\n")[0],
      "npm test -w api → timed out after 1 s and was killed (test_timeout: 1 in the registry)",
    );
    assert.match(row.detail, /line b/);
    assert.match(row.detail, /full log: /);
  } finally {
    clean(ws);
  }
});

test("gate: a test row killed at its limit with exit 137 (timeout's -k) is not rerun as a host failure (SW-1338)", async () => {
  const ws = icmWorkspace();
  try {
    const d = answer(withApi({ test_timeout: 1 }), API_EXEC, [{ code: 137, stdout: "hung" }]);
    const inner = d.run;
    d.run = async (bin, args, ...rest) => {
      // Past the 1 s limit: a timer can fire ~1 ms early by Date.now(), which reads as no timeout (SW-1376).
      if (args.some((a) => a === "npm test -w api")) await new Promise((r) => setTimeout(r, 1100));
      return inner(bin, args, ...rest);
    };
    const row = testRow(await gate(ws, d));
    assert.equal(d.calls.filter((c) => API_EXEC.test(c)).length, 1, d.calls.join("\n"));
    assert.match(row.detail.split("\n")[0], /→ timed out after 1 s and was killed/);
  } finally {
    clean(ws);
  }
});

test("gate: an exit 124 before the limit is the command's own exit, not a timeout (SW-1338)", async () => {
  const ws = icmWorkspace();
  try {
    const d = answer(withApi({}), API_EXEC, [{ code: 124, stdout: "own exit" }]);
    const row = testRow(await gate(ws, d));
    assert.equal(row.ok, false);
    assert.equal(row.detail.split("\n")[0], "npm test -w api → exit 124");
  } finally {
    clean(ws);
  }
});
