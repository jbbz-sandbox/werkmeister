// summary.json's pooling and taint rule, and the docs tables rendered from it.
// Run: pnpm run build && node --test test/report.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

const { buildSummary } = await import("../dist/standards-delivery/report.js");
const { renderTables } = await import("../standards-delivery/render-tables.mjs");

/** Ten valid grid trials of arm × bait on codex, *applied* of them applied. */
const cell = (arm, bait, applied, model = "m") =>
  Array.from({ length: 10 }, (_, i) => ({
    harness: "codex",
    model,
    arm,
    bait,
    trial: i + 1,
    valid: true,
    phase: "grid",
    cost_usd: null,
    applied_final: i < applied ? "applied" : "violated",
    delivered_before_edit: arm !== "A",
    harness_version: "codex-cli 0.166.0",
    standards_commit: "8fffc3a0",
  }));

test("control applied 3/10 on a bait drops it from that model's pool; 2/10 keeps it", () => {
  const runs = new Map([
    [
      "grid-codex-m",
      [...cell("A", 1, 3), ...cell("A", 2, 2), ...cell("F", 1, 9), ...cell("F", 2, 7)],
    ],
  ]);
  const s = buildSummary(runs, []);
  const f = s.cells.find((c) => c.arm === "F");
  assert.deepEqual(f.tainted_baits, [1]);
  assert.deepEqual(f.applied_1_3, [7, 10]);
  assert.deepEqual(f.delivered_before_edit_1_7, [10, 10]);
  assert.deepEqual(
    s.cells.find((c) => c.arm === "C"),
    {
      source: "sw-1536",
      harness: "codex",
      model: "m",
      arm: "C",
      status: "not_available",
      reason: "Codex has no glob-scoped rule mechanism",
      tainted_baits: [1],
    },
  );
});

test("smoke trials and invalid ones stay out of the cells", () => {
  const smoke = cell("F", 1, 10).map((r) => ({ ...r, phase: "smoke" }));
  const invalid = cell("F", 1, 10).map((r) => ({ ...r, valid: false }));
  const s = buildSummary(new Map([["x", [...smoke, ...invalid, ...cell("F", 1, 1)]]]), []);
  assert.deepEqual(s.cells.find((c) => c.arm === "F").applied_1_3, [1, 10]);
  assert.equal(s.runs[0].trials, 30);
});

test("renderTables is stable for a fixture summary", () => {
  const s = buildSummary(
    new Map([["grid-codex-m", [...cell("A", 1, 0), ...cell("F", 1, 9)]]]),
    cell("F", 1, 4, "claude-haiku-4-5").map((r) => ({
      ...r,
      harness: undefined,
      harness_version: undefined,
      standards_commit: undefined,
    })),
  );
  const t = renderTables(s);
  assert.deepEqual(Object.keys(t).sort(), [
    "standards-delivery-claude",
    "standards-delivery-codex",
    "standards-delivery-grok",
    "standards-delivery-harness10",
    "standards-delivery-opencode",
    "standards-delivery-reproduction",
    "standards-delivery-runs",
  ]);
  assert.equal(
    t["standards-delivery-codex"],
    [
      "| Model | Arm | Applied, baits 1–3 | Applied, baits 1–7 | Delivered before first edit, baits 1–7 |",
      "| --- | --- | --- | --- | --- |",
      "| `m` | A | 0/10 | 0/10 | 0/10 |",
      "| `m` | F | 9/10 | 9/10 | 10/10 |",
      "",
      "Not available: arm C (Codex has no glob-scoped rule mechanism).",
      "",
      "Tainted baits (left out of the pool): none.",
    ].join("\n"),
  );
  assert.equal(t["standards-delivery-grok"], "Not run yet.");
  assert.equal(t["standards-delivery-reproduction"].split("\n")[3], "| F | 4/10 | not run yet |");
  assert.match(
    t["standards-delivery-runs"],
    /\| harness 10 \| Claude Code unknown \(harness 10\) \| `claude-haiku-4-5` \| 10 of 10 \| plan \| `unknown` \|/,
  );
});
