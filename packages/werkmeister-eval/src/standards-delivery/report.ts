/**
 * `results/summary.json`: per source × harness × model × kind of task × arm, what happened on each
 * bait, and the arms compared bait by bait with an interval. A bait the control arm A applies in 30%
 * or more of its trials can't show an effect ("tainted"): its counts stay in the summary, but pools
 * and comparisons leave it out. The docs page's tables are rendered from this file by
 * `standards-delivery/render-tables.mjs`.
 */
import { ARMS, CASE_ARMS, HARNESSES, type HarnessId, NOT_AVAILABLE } from "./arms.js";
import { type CaseSet, caseFor, KINDS, type Kind, score, TASK_IDS, type TaskKey } from "./tasks.js";

export type Source = "harness10" | "sw-1536";
/** Trials that applied the rule, of the valid ones. */
type Pair = [number, number];

export interface SummaryRecord {
  harness?: HarnessId;
  model: string;
  arm: string;
  bait: TaskKey;
  kind?: Kind;
  valid: boolean;
  phase: string;
  applied: string | null;
  applied_final?: string | null;
  scored_file: string | null;
  file_text: string | null;
  delivered_before_edit: boolean | null;
  cost_usd: number | null;
  harness_version?: string;
  standards_commit?: string;
}

/** `low` and `high` are null when every bait differs by the same amount: there is no spread to build on. */
export interface Interval {
  mean: number;
  low: number | null;
  high: number | null;
}

interface Group {
  source: Source;
  harness: HarnessId;
  model: string;
  kind: Kind;
}

export interface Summary {
  runs: {
    source: Source;
    tag: string;
    harness: HarnessId;
    model: string;
    kind: Kind;
    harness_version: string;
    standards_commit: string;
    cost_usd: number | null;
    trials: number;
    valid: number;
  }[];
  cells: (Group & {
    arm: string;
    status: "ok" | "not_available";
    reason?: string;
    /** Bait → applied of valid trials, tainted baits included. The counts below leave those out. */
    baits?: Record<number, Pair>;
    applied?: Pair;
    /** Trials that ended with no edit: the agent stopped to ask, or gave up. */
    stopped?: number;
    /** Trials the scorer can't decide and nobody scored by hand. */
    undecided?: number;
    delivered_before_edit?: Pair;
    vs_control?: Interval | null;
    tainted_baits: number[];
  })[];
  comparisons: (Group & {
    arms: [string, string];
    /** Bait → the first arm's applied share minus the second's. */
    diffs: Record<number, number>;
    interval: Interval | null;
  })[];
}

/** JIT's gate + skills, ICM without a gate, ICM with its own gate. */
const COMPARED: [string, string][] = [
  ["F", "H"],
  ["I", "H"],
  ["F", "I"],
];

/** Two-sided 95% Student t, by degrees of freedom from 1. */
const T95 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447];

/**
 * The mean of per-bait differences with its 95% paired t interval, cut to the −1…1 a share can differ
 * by. The bait is the unit, not the trial: repeats of one bait nearly always agree, so pooling them
 * would claim a certainty the few baits don't give.
 */
export function interval(diffs: number[]): Interval | null {
  const n = diffs.length;
  if (n < 2) return null;
  if (n - 1 > T95.length) throw new Error(`no t value for ${n} baits: extend T95`);
  const mean = diffs.reduce((a, b) => a + b, 0) / n;
  if (Math.max(...diffs) - Math.min(...diffs) < 1e-9) return { mean, low: null, high: null };
  const variance = diffs.reduce((sum, d) => sum + (d - mean) ** 2, 0) / (n - 1);
  const half = T95[n - 2] * Math.sqrt(variance / n);
  return { mean, low: Math.max(-1, mean - half), high: Math.min(1, mean + half) };
}

/** A saved trial under today's scorer; its hand score counts only where the scorer can't decide. */
function verdict(set: CaseSet, r: SummaryRecord): string {
  if (r.applied === "punted") return "punted";
  const c = caseFor(set, r.bait, kindOf(r));
  const now = score(c, r.scored_file ?? c.file, r.file_text ?? "");
  return now === "manual" && r.applied === "manual" ? (r.applied_final ?? now) : now;
}

type Scored = SummaryRecord & { verdict: string };

const count = <T>(rs: T[], f: (r: T) => boolean): Pair => [rs.filter(f).length, rs.length];
const applied = (r: Scored) => r.verdict === "applied";
/** Whether the control arm applies the rule too often for a task to show what the standard adds. */
const showsNoEffect = ([a, n]: Pair) => n > 0 && a / n >= 0.3;

function addGroup(set: CaseSet, summary: Summary, group: Group, records: SummaryRecord[]): void {
  const rows = records.map((r) => ({ ...r, verdict: verdict(set, r) }));
  const pair = (arm: string, bait: TaskKey) =>
    count(
      rows.filter((r) => r.arm === arm && r.bait === bait),
      applied,
    );
  const tainted = TASK_IDS.filter((b) => showsNoEffect(pair("A", b)));
  const kept: TaskKey[] = TASK_IDS.filter((b) => !tainted.includes(b));
  const diffs = (x: string, y: string): Record<number, number> =>
    Object.fromEntries(
      kept.flatMap((b) => {
        const [[ax, nx], [ay, ny]] = [pair(x, b), pair(y, b)];
        return nx && ny ? [[b, ax / nx - ay / ny]] : [];
      }),
    );

  for (const arm of ARMS) {
    const reason = NOT_AVAILABLE[group.harness][arm];
    if (reason) {
      summary.cells.push({
        ...group,
        arm,
        status: "not_available",
        reason,
        tainted_baits: tainted,
      });
      continue;
    }
    if (!rows.some((r) => r.arm === arm)) continue;
    const pool = rows.filter((r) => r.arm === arm && kept.includes(r.bait));
    summary.cells.push({
      ...group,
      arm,
      status: "ok",
      baits: Object.fromEntries(
        TASK_IDS.map((b) => [b, pair(arm, b)] as const).filter(([, [, n]]) => n > 0),
      ),
      applied: count(pool, applied),
      stopped: pool.filter((r) => r.verdict === "punted").length,
      undecided: pool.filter((r) => r.verdict === "manual").length,
      delivered_before_edit: count(pool, (r) => r.delivered_before_edit === true),
      vs_control: arm === "A" ? null : interval(Object.values(diffs(arm, "A"))),
      tainted_baits: tainted,
    });
  }
  for (const [x, y] of COMPARED) {
    const d = diffs(x, y);
    if (Object.keys(d).length)
      summary.comparisons.push({
        ...group,
        arms: [x, y],
        diffs: d,
        interval: interval(Object.values(d)),
      });
  }
}

const kindOf = (r: SummaryRecord): Kind => r.kind ?? "conflict";

export interface CaseRow {
  case: string;
  kind: Kind;
  /** Arm → applied of valid trials, for each of {@link CASE_ARMS}. */
  arms: Record<string, Pair>;
  /** Why the row says nothing about the standard; "" when it can. */
  note: string;
}

/** What a `cases` run found: each task's arms side by side, scored with the tree's checks as they are now. */
export function caseRows(
  set: CaseSet,
  tasks: [key: TaskKey, kind: Kind][],
  records: SummaryRecord[],
): CaseRow[] {
  const rows = records.filter((r) => r.valid).map((r) => ({ ...r, verdict: verdict(set, r) }));
  return tasks.map(([key, kind]) => {
    const mine = rows.filter((r) => r.bait === key && kindOf(r) === kind);
    const arms = Object.fromEntries(
      CASE_ARMS.map((arm) => [
        arm,
        count(
          mine.filter((r) => r.arm === arm),
          applied,
        ),
      ]),
    );
    const note = !arms.A[1]
      ? "no control result"
      : showsNoEffect(arms.A)
        ? "can't show an effect: applied without the standard"
        : "";
    return { case: String(key), kind, arms, note };
  });
}

/** The summary of this suite's run DBs (by tag; smoke trials left out of the cells) and harness 10's import. */
export function buildSummary(
  set: CaseSet,
  runs: Map<string, SummaryRecord[]>,
  harness10: SummaryRecord[],
): Summary {
  const summary: Summary = { runs: [], cells: [], comparisons: [] };
  const add = (source: Source, tag: string, records: SummaryRecord[]) => {
    for (const model of [...new Set(records.map((r) => r.model))].sort()) {
      const rs = records.filter((r) => r.model === model);
      const costs = rs.map((r) => r.cost_usd).filter((c): c is number => c !== null);
      summary.runs.push({
        source,
        tag,
        harness: rs[0].harness ?? "claude",
        model,
        kind: kindOf(rs[0]),
        harness_version: rs[0].harness_version ?? "unknown (harness 10)",
        standards_commit: rs[0].standards_commit ?? "unknown",
        cost_usd: costs.length ? Math.round(costs.reduce((a, b) => a + b, 0) * 100) / 100 : null,
        trials: rs.length,
        valid: rs.filter((r) => r.valid).length,
      });
    }
  };
  add("harness10", "harness10", harness10);
  for (const [tag, records] of runs) add("sw-1536", tag, records);

  const groups = (source: Source, harness: HarnessId, records: SummaryRecord[]) => {
    for (const model of [...new Set(records.map((r) => r.model))].sort())
      for (const kind of KINDS) {
        const rows = records.filter((r) => r.model === model && kindOf(r) === kind);
        if (rows.length) addGroup(set, summary, { source, harness, model, kind }, rows);
      }
  };
  groups(
    "harness10",
    "claude",
    harness10.filter((r) => r.valid),
  );
  const grid = [...runs.values()].flat().filter((r) => r.phase === "grid" && r.valid);
  for (const harness of HARNESSES)
    groups(
      "sw-1536",
      harness,
      grid.filter((r) => r.harness === harness),
    );
  return summary;
}
