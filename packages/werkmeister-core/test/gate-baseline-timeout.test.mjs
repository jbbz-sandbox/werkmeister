// SW-1590: one slow answer from a page (a busy host, an idle dev server) failed the whole gate.

import assert from "node:assert/strict";
import { test } from "node:test";

import { clean, DIFF_API, deps, gate, icmWorkspace } from "./gate-helpers.mjs";

const TIMEOUT = { ok: false, detail: "timeout" };
const OK = { ok: true, detail: "HTTP 200" };

/** A gate whose baseline probe answers *results* in turn (the last repeats). */
async function baselineWith(results) {
  const ws = icmWorkspace();
  try {
    let probes = 0;
    const probe = async () => results[Math.min(probes++, results.length - 1)];
    const g = await gate(ws, deps([DIFF_API], { probe }));
    return { g, row: g.checks.find((c) => c.name === "baseline api"), probes };
  } finally {
    clean(ws);
  }
}

test("gate: a baseline probe that times out once is tried again, and its row says so (SW-1590)", async () => {
  const { g, row, probes } = await baselineWith([TIMEOUT, OK]);
  assert.equal(probes, 2);
  assert.equal(row.ok, true);
  assert.match(row.detail, /→ HTTP 200, retried once after timeout$/);
  assert.equal(g.ok, true, JSON.stringify(g.checks));
});

test("gate: a baseline probe that times out twice fails the gate after two probes (SW-1590)", async () => {
  const { g, row, probes } = await baselineWith([TIMEOUT]);
  assert.equal(probes, 2);
  assert.equal(row.ok, false);
  assert.match(row.detail, /→ timeout, retried once after timeout$/);
  assert.equal(g.ok, false);
});

for (const [what, result] of [
  ["a passing answer", OK],
  ["an HTTP error", { ok: false, detail: "HTTP 502" }],
  ["a refused connection", { ok: false, detail: "ECONNREFUSED" }],
])
  test(`gate: ${what} from a baseline probe is not retried (SW-1590)`, async () => {
    const { row, probes } = await baselineWith([result]);
    assert.equal(probes, 1);
    assert.equal(row.ok, result.ok);
    assert.doesNotMatch(row.detail, /retried/);
  });
