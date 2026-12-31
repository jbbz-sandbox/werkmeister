// summary.json's per-task counts, taint rule and intervals, and the docs tables rendered from it.
// Run: pnpm run build && node --test test/report.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const report = await import("../dist/standards-delivery/report.js");
const { loadCases } = await import("../dist/standards-delivery/tasks.js");
const { renderTables } = await import("../standards-delivery/render-tables.mjs");

const { interval } = report;
const fixture = loadCases(fileURLToPath(new URL("fixtures/standards", import.meta.url)));
// Tasks 5 to 7 have no fixture; their trials here are hand-scored, so any check will do.
const stubs = ["request-body", "flaky-call", "caught-error"].map((name) => ({
  ...fixture.cases.find((c) => c.id === "service/paginated-list"),
  id: `service/${name}`,
}));
const CASES = { ...fixture, cases: [...fixture.cases, ...stubs] };
const buildSummary = (runs, harness10) => report.buildSummary(CASES, runs, harness10);

const NOT_FOUND =
  "const c = await this.categories.findById(id); if (!c) throw new NotFoundException();";
const NULL_BODY = "return this.categories.findById(id);";

/** *n* valid grid trials of arm × bait on codex, *applied* of them applied by the hand score of a file with no text. */
const cell = (arm, bait, applied, { model = "m", n = 10, ...extra } = {}) =>
  Array.from({ length: n }, (_, i) => ({
    harness: "codex",
    model,
    arm,
    bait,
    trial: i + 1,
    valid: true,
    phase: "grid",
    cost_usd: null,
    applied: "manual",
    applied_final: i < applied ? "applied" : "violated",
    scored_file: null,
    file_text: "",
    delivered_before_edit: arm !== "A",
    harness_version: "codex-cli 0.166.0",
    standards_commit: "8fffc3a0",
    ...extra,
  }));
const summary = (...cells) => buildSummary(new Map([["grid-codex-m", cells.flat()]]), []);
const arm = (s, a, kind = "conflict") => s.cells.find((c) => c.arm === a && c.kind === kind);
const near = (got, want) => assert.ok(Math.abs(got - want) < 0.005, `${got} is not ${want}`);

test("a task the control applies in 30% of trials leaves the pool, but its counts stay", () => {
  const s = summary(cell("A", 1, 3), cell("A", 2, 2), cell("F", 1, 9), cell("F", 2, 7));
  const f = arm(s, "F");
  assert.deepEqual(f.tainted_baits, [1]);
  assert.deepEqual(f.baits, { 1: [9, 10], 2: [7, 10] });
  assert.deepEqual(f.applied, [7, 10]);
  assert.deepEqual(f.delivered_before_edit, [10, 10]);
  assert.deepEqual(arm(s, "C"), {
    source: "sw-1536",
    harness: "codex",
    model: "m",
    kind: "conflict",
    arm: "C",
    status: "not_available",
    reason: "Codex has no glob-scoped rule mechanism",
    tainted_baits: [1],
  });
  const five = summary(cell("A", 1, 2, { n: 5 }), cell("A", 2, 1, { n: 5 }));
  assert.deepEqual(arm(five, "A").tainted_baits, [1]);
});

test("arms are compared task by task, with a paired t interval over tasks", () => {
  // the suite's published Haiku 4.5 counts for F and H, before the 2026-12-30 rescoring
  const f = [8, 10, 1, 6, 1, 8, 8];
  const h = [0, 10, 0, 0, 0, 10, 1];
  const s = summary(
    ...f.map((n, i) => cell("F", i + 1, n)),
    ...h.map((n, i) => cell("H", i + 1, n)),
  );
  assert.equal(s.comparisons.length, 1);
  const [c] = s.comparisons;
  assert.deepEqual(c.arms, ["F", "H"]);
  near(c.diffs[1], 0.8);
  near(c.diffs[6], -0.2);
  near(c.interval.mean, 0.3);
  near(c.interval.low, -0.06);
  near(c.interval.high, 0.66);
});

test("interval: too few tasks, no spread, bounds cut to -1 and 1, and no silent guess past the t table", () => {
  assert.equal(interval([]), null);
  assert.equal(interval([0.5]), null);
  assert.deepEqual(interval([1, 1, 1]), { mean: 1, low: null, high: null });
  assert.equal(interval([1, 0.4, 1, 1]).high, 1);
  assert.equal(interval([-1, -0.4, -1, -1]).low, -1);
  assert.throws(() => interval(Array(8).fill(0)), /no t value for 8 baits/);
});

test("a trial with no edit is stopped, not undecided, and stays in the count of trials", () => {
  const stopped = cell("F", 1, 0, { n: 3, applied: "punted", applied_final: "punted" });
  const undecided = cell("F", 1, 0, { n: 2, applied_final: "manual" });
  const f = arm(summary(stopped, undecided, cell("F", 1, 4, { n: 5 })), "F");
  assert.deepEqual([f.applied, f.stopped, f.undecided], [[4, 10], 3, 2]);
});

test("plain and conflict trials are reported apart; a record with no kind is a conflict one", () => {
  const s = summary(
    cell("A", 1, 0),
    cell("F", 1, 2),
    cell("A", 1, 0, { kind: "plain" }),
    cell("F", 1, 9, { kind: "plain" }),
  );
  assert.deepEqual(arm(s, "F").applied, [2, 10]);
  assert.deepEqual(arm(s, "F", "plain").applied, [9, 10]);
});

test("a saved file is scored again; a hand score counts only where the scorer can't decide", () => {
  const saved = (file_text, applied, applied_final) =>
    cell("F", 4, 0, { n: 1, scored_file: "src/a.ts", file_text, applied, applied_final });
  const f = arm(
    summary(
      saved(NOT_FOUND, "violated", "violated"),
      saved(NULL_BODY, "manual", "applied"),
      saved("nothing to go on", "manual", "applied"),
      saved("nothing to go on", "manual", "manual"),
    ),
    "F",
  );
  assert.deepEqual([f.applied, f.undecided], [[2, 4], 1]);
});

test("a trial with no scored file stays undecided, also when a rule only asks what is missing", () => {
  const check = {
    patterns: { offset: "offset" },
    rules: [{ verdict: "applied", none: ["offset"] }],
  };
  const cases = CASES.cases.map((c) => (c.id === "service/paginated-list" ? { ...c, check } : c));
  const trials = cell("F", 1, 0, { n: 3, applied_final: "manual" });
  const s = report.buildSummary({ ...CASES, cases }, new Map([["grid-codex-m", trials]]), []);
  const f = arm(s, "F");
  assert.deepEqual([f.applied, f.undecided], [[0, 3], 3]);
});

test("caseRows: each arm's applied of valid trials, and a note when the row can't show an effect", () => {
  const id = "service/missing-record";
  const trials = (arm, applied, extra) => cell(arm, id, applied, { kind: "plain", n: 4, ...extra });
  const rows = (...cells) => report.caseRows(CASES, [[id, "plain"]], cells.flat());

  const invalid = trials("F", 4, { valid: false });
  const otherKind = trials("F", 4, { kind: "conflict" });
  assert.deepEqual(rows(trials("A", 1), trials("F", 3), trials("J", 4), invalid, otherKind), [
    { case: id, kind: "plain", arms: { A: [1, 4], F: [3, 4], J: [4, 4] }, note: "" },
  ]);
  assert.match(rows(trials("A", 2), trials("F", 4))[0].note, /^can't show an effect/);
  assert.equal(rows(trials("F", 4))[0].note, "no control result");
  assert.throws(
    () =>
      report.caseRows(
        CASES,
        [],
        trials("A", 1).map((r) => ({ ...r, bait: "service/nope" })),
      ),
    /needs the case service\/nope with a plain task/,
  );
});

test("task 3 is scored by the wording its trial ran", () => {
  const now = {
    n: 1,
    applied: "violated",
    applied_final: "violated",
    scored_file: "pipelines/index_products.py",
    file_text: 'doc["indexed_at"] = int(time.time() * 1000)\n',
  };
  const s = summary(cell("F", 3, 0, now), cell("F", 3, 0, { ...now, kind: "plain" }));
  assert.deepEqual(arm(s, "F").applied, [1, 1]);
  assert.deepEqual(arm(s, "F", "plain").applied, [0, 1]);
});

test("smoke trials and invalid ones stay out of the cells", () => {
  const s = summary(
    cell("F", 1, 10, { phase: "smoke" }),
    cell("F", 1, 10, { valid: false }),
    cell("F", 1, 1),
  );
  assert.deepEqual(arm(s, "F").applied, [1, 10]);
  assert.equal(s.runs[0].trials, 30);
});

test("this suite's Haiku 4.5 counts fill the reproduction table, over tasks 1-3 only", () => {
  const haiku = { model: "claude-haiku-4-5", harness: "claude" };
  const rows = ["A", "F"].flatMap((a) =>
    [1, 3, 4].flatMap((b) => cell(a, b, a === "F" ? 10 : 0, haiku)),
  );
  const plain = cell("F", 2, 10, { ...haiku, kind: "plain" });
  const t = renderTables(buildSummary(new Map([["grid-claude-x", [...rows, ...plain]]]), []));
  assert.deepEqual(t["standards-delivery-reproduction"].split("\n").slice(2), [
    "| A | – | 0/20 |",
    "| F | – | 20/20 |",
    "| H | – | not run yet |",
  ]);
  assert.match(t["standards-delivery-claude"], /\| F \|.* \| \+1\.00 \(no spread\) \|/);
});

test("renderTables is stable for a fixture summary", () => {
  const plain = { harness: "claude", kind: "plain", n: 5 };
  const s = buildSummary(
    new Map([
      [
        "grid-codex-m",
        [...cell("A", 1, 0), ...cell("A", 2, 0), ...cell("F", 1, 9), ...cell("F", 2, 6)],
      ],
      [
        "grid-plain-claude-m",
        [
          ...cell("A", 1, 0, plain),
          ...cell("A", 2, 5, plain),
          ...cell("F", 1, 5, plain),
          ...cell("F", 2, 5, plain),
          ...cell("H", 1, 4, plain),
        ],
      ],
    ]),
    cell("F", 1, 4, {
      model: "claude-haiku-4-5",
      harness: undefined,
      harness_version: undefined,
      standards_commit: undefined,
    }),
  );
  const t = renderTables(s);
  assert.deepEqual(Object.keys(t).sort(), [
    "standards-delivery-claude",
    "standards-delivery-claude-plain",
    "standards-delivery-codex",
    "standards-delivery-gate-icm",
    "standards-delivery-grok",
    "standards-delivery-harness10",
    "standards-delivery-opencode",
    "standards-delivery-reproduction",
    "standards-delivery-runs",
  ]);
  const head =
    "| Model | Arm | Task 1 | Task 2 | Task 3 | Task 4 | Task 5 | Task 6 | Task 7 | All | Stopped to ask | Undecided | Delivered before first edit | Minus control (95% interval) |";
  assert.equal(
    t["standards-delivery-codex"],
    [
      head,
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
      "| `m` | A | 0/10 | 0/10 | – | – | – | – | – | 0/20 | 0 | 0 | 0/20 | – |",
      "| `m` | F | 9/10 | 6/10 | – | – | – | – | – | 15/20 | 0 | 0 | 20/20 | +0.75 (−1.00 to 1.00) |",
      "",
      "Not available: arm C (Codex has no glob-scoped rule mechanism).",
      "",
      "Tasks marked \\* and left out of the columns after them: none.",
    ].join("\n"),
  );
  assert.deepEqual(t["standards-delivery-claude-plain"].split("\n").slice(2), [
    "| `m` | A | 0/5 | 5/5\\* | – | – | – | – | – | 0/5 | 0 | 0 | 0/5 | – |",
    "| `m` | F | 5/5 | 5/5\\* | – | – | – | – | – | 5/5 | 0 | 0 | 5/5 | – |",
    "| `m` | H | 4/5 | –\\* | – | – | – | – | – | 4/5 | 0 | 0 | 5/5 | – |",
    "",
    "Tasks marked \\* and left out of the columns after them: `m`: 2.",
  ]);
  assert.equal(
    t["standards-delivery-gate-icm"].split("\n")[2],
    "| plain | this suite | `m` | F − H | +0.20 | – | – | – | – | – | – | – |",
  );
  assert.equal(t["standards-delivery-grok"], "Not run yet.");
  assert.equal(t["standards-delivery-reproduction"].split("\n")[3], "| F | 4/10 | not run yet |");
  assert.match(
    t["standards-delivery-runs"],
    /\| harness 10 \| conflict \| Claude Code unknown \(harness 10\) \| `claude-haiku-4-5` \| 10 of 10 \| plan \| `unknown` \|/,
  );
});
