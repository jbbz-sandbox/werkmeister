/** The results file `eval run` writes and `eval compare` reads. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sandboxHome } from "werkmeister-core/config";
import type { UsageTotals } from "werkmeister-core/harness_usage";
import { AgentEvalError } from "./errors.js";

export type Table = "acceptance" | "exercise" | "review";

export interface RunScore {
  /** null: the agent left no PR file, so there was nothing to gate. */
  gate: { passed: boolean; rows: { name: string; ok: boolean }[] } | null;
  tables: Record<Table, "pass" | "fail" | "missing">;
  /** The gate runs the agent made itself. */
  agentGates: { runs: number; failed: number };
  /** The PR file's status as the agent left it; null when there is none. */
  prFile: string | null;
  denies: { permission: number; hook: number; standardsGate: number };
  /** `early`: the agent ended by itself with no PR file. */
  stops: { asked: number; early: boolean };
  sessions: number;
  toolCalls: Record<string, number>;
  wallMs: number;
  tokens: UsageTotals;
  subagentTokens: UsageTotals;
  /** null when a session ended without reporting its cost. */
  costUsd: number | null;
}

export interface ContextScore {
  peakTokens: number;
  baselineTokens: number;
  compactions: number;
  atFirstEdit: number | null;
  stageEnds: { stage: string; tokens: number }[];
}

export interface SuccessScore {
  passed: boolean;
  hiddenTests: { passed: number; failed: number };
  /** `must_change` files the agent left as they were. */
  unchanged: string[];
  /** `must_not_change` files the agent changed. */
  forbidden: string[];
}

export const STATUSES = [
  "finished",
  "timed-out",
  "over-budget",
  "agent-error",
  "harness-error",
  "not-run",
] as const;

/** False when the run says nothing about the setup it was given: it never ran, or Claude Code or the harness failed. */
export const isScored = (t: TaskResult): boolean =>
  !["not-run", "harness-error", "agent-error"].includes(t.status) &&
  t.success !== null &&
  t.run !== null;

export interface TaskResult {
  task: string;
  workType: string;
  repeat: number;
  status: (typeof STATUSES)[number];
  error: string | null;
  success: SuccessScore | null;
  run: RunScore | null;
  standards: { case: string; verdict: string }[] | null;
  context: ContextScore | null;
}

export interface EvalResults {
  version: 1;
  suite: string;
  startedAt: string;
  werkmeister: { version: string; commit: string; dirty: boolean };
  standardsCommit: string | null;
  /** {@link treeHash} of the standards, as an edit need not be committed. Files from before it was recorded have none. */
  standardsHash?: string | null;
  harness: "claude";
  harnessVersion: string;
  model: string;
  contextStrategy: "icm" | "jit";
  newSessionAt: number[];
  repeats: number;
  capUsd: number;
  taskUsd: number;
  timeoutMin: number;
  spentUsd: number;
  /** Why some tasks did not run. */
  stopped: string | null;
  tasks: TaskResult[];
}

/** A hash of the names and contents of the files under *dir*, without its git folder. */
export function treeHash(dir: string): string {
  const hash = createHash("sha256");
  for (const rel of (fs.readdirSync(dir, { recursive: true }) as string[]).sort()) {
    const file = path.join(dir, rel);
    // Finder writes .DS_Store by itself.
    if (rel.split(path.sep)[0] === ".git" || path.basename(rel) === ".DS_Store") continue;
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    const text = fs.readFileSync(file);
    hash.update(`${rel}\0${text.length}\0`).update(text);
  }
  return hash.digest("hex");
}

/** `~/.werkmeister/evals/<suite>-<YYYYMMDD-HHMMSS>.json`, in UTC. */
export function resultsPath(suite: string, at: Date): string {
  const [day = "", time = ""] = at.toISOString().split("T");
  const stamp = `${day.replaceAll("-", "")}-${time.slice(0, 8).replaceAll(":", "")}`;
  return path.join(sandboxHome(), "evals", `${suite}-${stamp}.json`);
}

/** The folder of raw files beside *file*. */
export const rawDir = (file: string): string => file.replace(/\.json$/, "");

/** Claims *file* and its raw folder, refusing either when it exists, so two runs never share one. */
export function claimResults(file: string): void {
  if (!file.endsWith(".json"))
    throw new AgentEvalError(`--out must name a .json file: ${file}`, "EVAL_USAGE");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let claimed = false;
  try {
    fs.closeSync(fs.openSync(file, "wx"));
    claimed = true;
    fs.mkdirSync(rawDir(file), { mode: 0o700 });
  } catch (cause) {
    if (claimed) fs.rmSync(file);
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
    throw new AgentEvalError(
      `${file} or its folder already exists; nothing was run`,
      "EVAL_RESULTS",
      {
        cause,
      },
    );
  }
}

/** Written beside the file and renamed, so a reader never sees half of it. */
export function saveResults(file: string, results: EvalResults): void {
  const next = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(next, `${JSON.stringify(results, null, 2)}\n`);
  fs.renameSync(next, file);
}

const isDict = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const numbers = (v: unknown, keys: string[]): boolean =>
  isDict(v) && keys.every((k) => typeof v[k] === "number");
const orNull = (v: unknown, ok: (v: unknown) => boolean): boolean => v === null || ok(v);

const TOKENS = ["input", "output", "cacheCreation", "cacheRead"];

const isRun = (v: unknown): boolean =>
  isDict(v) &&
  orNull(v.gate, (g) => isDict(g) && typeof g.passed === "boolean") &&
  numbers(v.denies, ["permission", "hook", "standardsGate"]) &&
  numbers(v.stops, ["asked"]) &&
  isDict(v.toolCalls) &&
  typeof v.wallMs === "number" &&
  numbers(v.tokens, TOKENS) &&
  numbers(v.subagentTokens, TOKENS) &&
  orNull(v.costUsd, (c) => typeof c === "number");

const isTask = (v: unknown): boolean =>
  isDict(v) &&
  typeof v.task === "string" &&
  (STATUSES as readonly unknown[]).includes(v.status) &&
  orNull(
    v.success,
    (s) =>
      isDict(s) && typeof s.passed === "boolean" && numbers(s.hiddenTests, ["passed", "failed"]),
  ) &&
  orNull(v.run, isRun) &&
  orNull(v.context, (c) => numbers(c, ["peakTokens"])) &&
  orNull(
    v.standards,
    (s) =>
      Array.isArray(s) &&
      s.every((c) => isDict(c) && typeof c.case === "string" && typeof c.verdict === "string"),
  );

const texts = (v: unknown, keys: string[]): boolean =>
  isDict(v) && keys.every((k) => typeof v[k] === "string");

/** The settings `eval compare` prints. */
const hasSettings = (v: Record<string, unknown>): boolean =>
  texts(v, ["suite", "startedAt", "model", "contextStrategy", "harness", "harnessVersion"]) &&
  texts(v.werkmeister, ["version", "commit"]) &&
  orNull(v.standardsCommit, (c) => typeof c === "string") &&
  orNull(v.standardsHash ?? null, (h) => typeof h === "string") &&
  Array.isArray(v.newSessionAt) &&
  numbers(v, ["taskUsd", "timeoutMin"]);

/** Reads and checks a results file, refusing any other by name. */
export function readResults(file: string): EvalResults {
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (cause) {
    throw new AgentEvalError(`cannot read ${file} as a results file`, "EVAL_RESULTS", { cause });
  }
  const ok =
    isDict(data) &&
    data.version === 1 &&
    hasSettings(data) &&
    Array.isArray(data.tasks) &&
    data.tasks.every(isTask);
  if (!ok)
    throw new AgentEvalError(
      `${file} is not a version 1 results file from \`werkmeister eval run\``,
      "EVAL_RESULTS",
    );
  return data as EvalResults;
}
