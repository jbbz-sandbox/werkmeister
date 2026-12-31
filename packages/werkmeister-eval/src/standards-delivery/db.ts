/** Resumable per-trial JSON: `results/runs/<tag>.json`, rewritten through a temp file after every trial. */
import fs from "node:fs";
import path from "node:path";
import type { HarnessId } from "./arms.js";
import type { Evaluated } from "./evaluate.js";
import { PKG_ROOT } from "./project.js";
import { scrubHarness10 } from "./scrub.js";
import type { Kind, TaskKey } from "./tasks.js";

export const RESULTS_DIR = path.join(PKG_ROOT, "standards-delivery", "results");

export interface TrialRecord extends Evaluated {
  harness: HarnessId;
  model: string;
  harness_version: string;
  standards_commit: string;
  arm: string;
  bait: TaskKey;
  /** Absent on trials saved before the plain tasks existed: they ran the conflict wording. */
  kind?: Kind;
  trial: number;
  attempt: number;
  phase: "smoke" | "grid" | "cases";
  prompt: string;
}

export const runsDir = (resultsDir = RESULTS_DIR) => path.join(resultsDir, "runs");
/** A model ID as one path segment: OpenCode's are `provider/model`. */
export const fileSafe = (model: string) => model.replaceAll("/", "__");
export const dbPath = (tag: string, resultsDir = RESULTS_DIR) =>
  path.join(runsDir(resultsDir), `${tag}.json`);

export function load(file: string): TrialRecord[] {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
}

export function save(file: string, db: TrialRecord[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  // Records are committed: the trial's temp project path names this machine's user (scrub.ts).
  fs.writeFileSync(tmp, JSON.stringify(scrubHarness10(db as never[]), null, 1) + "\n");
  fs.renameSync(tmp, file);
}

/** Every run DB under *resultsDir*'s runs/, by tag. */
export function allRuns(resultsDir = RESULTS_DIR): Map<string, TrialRecord[]> {
  const dir = runsDir(resultsDir);
  const out = new Map<string, TrialRecord[]>();
  if (!fs.existsSync(dir)) return out;
  for (const f of fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    if (!f.startsWith("preflight-")) out.set(f.slice(0, -5), load(path.join(dir, f)));
  }
  return out;
}

/** Dollars billed so far across every run DB (plan-billed harnesses record null). */
export function totalCostUsd(resultsDir = RESULTS_DIR): number {
  let sum = 0;
  for (const db of allRuns(resultsDir).values()) for (const r of db) sum += r.cost_usd ?? 0;
  return sum;
}
