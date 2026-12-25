/**
 * `results/summary.json`: per source × harness × model × arm, applied and delivered counts pooled
 * over baits 1–3 and 1–7, with harness 10's taint rule (control arm A applied 3+ times of 10 on a
 * bait drops that bait from that model's pool). The docs page's tables are rendered from this file
 * by `standards-delivery/render-tables.mjs`.
 */
import { ARMS, HARNESSES, type HarnessId, NOT_AVAILABLE } from "./arms.js";
import { BAIT_IDS, ORIG_BAITS } from "./baits.js";

export type Source = "harness10" | "sw-1536";
type Pair = [number, number];

export interface SummaryRecord {
  harness?: HarnessId;
  model: string;
  arm: string;
  bait: number;
  valid: boolean;
  phase: string;
  applied_final?: string | null;
  delivered_before_edit: boolean | null;
  cost_usd: number | null;
  harness_version?: string;
  standards_commit?: string;
}

export interface Summary {
  runs: {
    source: Source;
    tag: string;
    harness: HarnessId;
    model: string;
    harness_version: string;
    standards_commit: string;
    cost_usd: number | null;
    trials: number;
    valid: number;
  }[];
  cells: {
    source: Source;
    harness: HarnessId;
    model: string;
    arm: string;
    status: "ok" | "not_available";
    reason?: string;
    applied_1_3?: Pair;
    applied_1_7?: Pair;
    delivered_before_edit_1_7?: Pair;
    tainted_baits: number[];
  }[];
}

const count = (rs: SummaryRecord[], f: (r: SummaryRecord) => boolean): Pair => [
  rs.filter(f).length,
  rs.length,
];
const applied = (r: SummaryRecord) => r.applied_final === "applied";

function cellsFor(
  source: Source,
  harness: HarnessId,
  model: string,
  rows: SummaryRecord[],
): Summary["cells"] {
  const tainted = BAIT_IDS.filter(
    (b) => rows.filter((r) => r.arm === "A" && r.bait === b && applied(r)).length >= 3,
  );
  const out: Summary["cells"] = [];
  for (const arm of ARMS) {
    const reason = NOT_AVAILABLE[harness][arm];
    if (reason) {
      out.push({
        source,
        harness,
        model,
        arm,
        status: "not_available",
        reason,
        tainted_baits: tainted,
      });
      continue;
    }
    const pool = rows.filter((r) => r.arm === arm && !tainted.includes(r.bait));
    if (!rows.some((r) => r.arm === arm)) continue;
    const orig = pool.filter((r) => ORIG_BAITS.includes(r.bait));
    out.push({
      source,
      harness,
      model,
      arm,
      status: "ok",
      applied_1_3: count(orig, applied),
      applied_1_7: count(pool, applied),
      delivered_before_edit_1_7: count(pool, (r) => r.delivered_before_edit === true),
      tainted_baits: tainted,
    });
  }
  return out;
}

/** The summary of this ticket's run DBs (by tag; smoke trials left out of the cells) and harness 10's import. */
export function buildSummary(
  runs: Map<string, SummaryRecord[]>,
  harness10: SummaryRecord[],
): Summary {
  const summary: Summary = { runs: [], cells: [] };
  const add = (source: Source, tag: string, records: SummaryRecord[]) => {
    for (const model of [...new Set(records.map((r) => r.model))].sort()) {
      const rs = records.filter((r) => r.model === model);
      const costs = rs.map((r) => r.cost_usd).filter((c): c is number => c !== null);
      summary.runs.push({
        source,
        tag,
        harness: rs[0].harness ?? "claude",
        model,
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

  const grid = [...runs.values()].flat().filter((r) => r.phase === "grid" && r.valid);
  const h10 = harness10.filter((r) => r.valid);
  for (const model of [...new Set(h10.map((r) => r.model))].sort())
    summary.cells.push(
      ...cellsFor(
        "harness10",
        "claude",
        model,
        h10.filter((r) => r.model === model),
      ),
    );
  for (const harness of HARNESSES)
    for (const model of [
      ...new Set(grid.filter((r) => r.harness === harness).map((r) => r.model)),
    ].sort())
      summary.cells.push(
        ...cellsFor(
          "sw-1536",
          harness,
          model,
          grid.filter((r) => r.harness === harness && r.model === model),
        ),
      );
  return summary;
}
