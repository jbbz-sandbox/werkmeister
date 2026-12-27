// SW-1576: a test row killed with exit 137 on both its runs, its container stopping with it, read
// `retry later (no capacity)`, so people reran a row that was killed again.

import assert from "node:assert/strict";
import { test } from "node:test";

import { writeLastStop } from "../dist/agent_state.js";
import { formatGate } from "../dist/pr_lifecycle.js";
import {
  API_EXEC,
  answer,
  clean,
  DIFF_API,
  deps,
  gate,
  icmWorkspace,
  testRow,
} from "./gate-helpers.mjs";

const STATUS = /^docker inspect -f \{\{\.State\.Status\}\} \{\{\.State\.StartedAt\}\} feat-api$/;

/** A gate whose api test row ends with *results* in turn, its container then in *status*. */
async function gateWith({ results = [{ code: 137 }], status, stop }) {
  const ws = icmWorkspace();
  try {
    if (stop) writeLastStop(ws, stop);
    const d = answer(
      deps([DIFF_API, [STATUS, { stdout: `${status} 2026-12-26T00:00:00Z\n` }]]),
      API_EXEC,
      results,
    );
    const g = await gate(ws, d);
    return { g, row: testRow(g), text: formatGate("app", g).join("\n") };
  } finally {
    clean(ws);
  }
}

for (const status of ["exited", "running"])
  test(`gate: a test row killed twice with exit 137 says so, its container ${status} (SW-1576)`, async () => {
    const { g, row, text } = await gateWith({ status });
    assert.equal(g.ok, false);
    assert.notEqual(g.retry, true, "exit 1, not 75");
    assert.match(row.detail, /exit 137, retried once after exit 137/);
    assert.match(text, /test api: .*killed twice \(exit 137\), probably out of memory/s);
    assert.doesNotMatch(text, /no capacity|retry later|rerun/);
  });

test("gate: a row killed twice by a stop werkmeister recorded still asks for a rerun (SW-1576)", async () => {
  const at = new Date(Date.now() + 60_000).toISOString();
  const { g, row } = await gateWith({
    status: "exited",
    stop: { at, why: "idle ≥ 30 min", killed: [] },
  });
  assert.equal(g.retry, true);
  assert.match(row.detail, /werkmeister stopped it at .*rerun `werkmeister pr open`/s);
  assert.doesNotMatch(row.detail, /out of memory/);
});
