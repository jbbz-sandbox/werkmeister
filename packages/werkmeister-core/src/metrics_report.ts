/**
 * The `metrics` MCP tool's report (SW-781, design SW-772 § Q1, § Q5, § Definitions): the flow
 * board, waits by cause per week, cycle and lead time, and usage rollups over a range, from the
 * event log, `usage.json` snapshots and current workspace state.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { liveWaiting, readSessions, sessionGone } from "./agent_state.js";
import { getReposRoot, sandboxHome } from "./config.js";
import { prSpans, releaseSpans, stageTimes } from "./flow_steps.js";
import { loadWorkspaceRepo } from "./global_config.js";
import { recordCheckout } from "./machine_setup.js";
import {
  branchFiles,
  type GateRowKind,
  gateRowKind,
  postmortemProblems,
  usageCachePath,
  WORK_TYPE_UNKNOWN,
} from "./metrics.js";
import { lifecycleOf } from "./pr_lifecycle.js";
import { warn } from "./reporter.js";
import {
  getWorkspaceUsage,
  type IcmStage,
  icmStage,
  listWorkspaces,
  type UsageTotals,
} from "./sandbox.js";
import type { UsageSnapshot } from "./usage_snapshot.js";

/**
 * A `metrics` range: the last 7, 30 or 90 days, or everything logged.
 *
 * @example
 * ```ts
 * import { type MetricsRange, metricsReport } from "werkmeister-core/sdk";
 *
 * const range: MetricsRange = "30d";
 * console.log((await metricsReport({ range })).tickets.length);
 * ```
 */
export type MetricsRange = "7d" | "30d" | "90d" | "all";
/** Every `MetricsRange`, in the order the Flow tab shows them. */
export const METRICS_RANGES: readonly MetricsRange[] = ["7d", "30d", "90d", "all"];
/**
 * What work waited on: a person's answer, host capacity, PR open → merge, gate exit-75 retries, or a release.
 *
 * @example
 * ```ts
 * import { metricsReport, type WaitCause } from "werkmeister-core/sdk";
 *
 * const { waits } = await metricsReport();
 * const cause: WaitCause = "person";
 * console.log(`${waits[cause]}s waiting on a person`);
 * ```
 */
export type WaitCause = "person" | "capacity" | "pr" | "gateRetry" | "release";
/**
 * A step of a PR's life (`SW-1211`): draft, CI, waiting for review, approved, or in the merge queue; then,
 * once merged, waiting for the release batch, or in it.
 *
 * @example
 * ```ts
 * import { metricsReport, type WaitStep } from "werkmeister-core/sdk";
 *
 * const step: WaitStep = "review";
 * const { waitsByWeek } = await metricsReport({ range: "30d" });
 * for (const w of waitsByWeek) console.log(w.week, w.steps[step]);
 * ```
 */
export type WaitStep = "draft" | "ci" | "review" | "approved" | "queue" | "batch" | "releasing";
/**
 * One sub-column of a flow column (`SW-1211`), with its own percentiles.
 *
 * @example
 * ```ts
 * import { type FlowStep, metricsReport } from "werkmeister-core/sdk";
 *
 * const { board } = await metricsReport({ range: "30d", workType: "feature" });
 * const steps: FlowStep[] = board.flatMap((col) => col.steps);
 * for (const s of steps) console.log(s.step, s.p50Minutes, s.p90Minutes, s.count);
 * ```
 */
export interface FlowStep extends Percentiles {
  /** An ICM stage in working, a {@link WaitStep} in pr-open and awaiting-release. */
  step: string;
  /** How many runs (working) or PRs p50/p90 come from. */
  count: number;
}
/**
 * One stretch of a PR in one step, for a workspace's Flow timeline (`SW-1211`).
 *
 * @example
 * ```ts
 * import { metricsReport, type TimelineStep } from "werkmeister-core/sdk";
 *
 * const { timelineSteps } = await metricsReport({ workspace: "my-workspace" });
 * const steps: TimelineStep[] = timelineSteps ?? [];
 * for (const s of steps) console.log(s.pr, s.step, s.from, s.to);
 * ```
 */
export interface TimelineStep {
  /** Which step. */
  step: WaitStep;
  /** The PR URL. */
  pr: string;
  /** When it began. */
  from: string;
  /** When it ended; now for the step an open PR is in. */
  to: string;
}
/**
 * A flow-board column: working (with its ICM stage), ready, pr-open, or merged and awaiting release.
 *
 * @example
 * ```ts
 * import { type FlowColumn, metricsReport } from "werkmeister-core/sdk";
 *
 * const column: FlowColumn = "pr-open";
 * const { board } = await metricsReport();
 * console.log(board.find((c) => c.column === column)?.wip);
 * ```
 */
export type FlowColumn = "working" | "ready" | "pr-open" | "awaiting-release";
/**
 * Seconds waited, per cause.
 *
 * @example
 * ```ts
 * import { metricsReport, type WaitSeconds } from "werkmeister-core/sdk";
 *
 * const waits: WaitSeconds = (await metricsReport({ range: "7d" })).waits;
 * console.log(waits.person, waits.capacity, waits.pr, waits.gateRetry, waits.release);
 * ```
 */
export type WaitSeconds = Record<WaitCause, number>;

/**
 * One open workspace on the flow board.
 *
 * @example
 * ```ts
 * import { type FlowCard, metricsReport } from "werkmeister-core/sdk";
 *
 * const { board } = await metricsReport();
 * const red: FlowCard[] = board.flatMap((col) => col.cards.filter((c) => c.overP90));
 * for (const c of red) console.log(c.workspace, c.ageMinutes, c.wait?.cause);
 * ```
 */
export interface FlowCard {
  /** The workspace folder name. */
  workspace: string;
  /** Its tracker key, or null when it has none. */
  ticket: string | null;
  /** The ICM stage chip; working cards only. */
  stage: IcmStage | null;
  /** When the card entered its column, or null when nothing recorded it. */
  enteredAt: string | null;
  /** Minutes since `enteredAt`, or null when that is unknown. */
  ageMinutes: number | null;
  /** Older than its work type's column p90 (the pooled one when `p90Pooled`): the red card. */
  overP90: boolean;
  /** The run's work type, `unknown` when nothing recorded it (`SW-1212`). */
  workType: string;
  /** `overP90` read the pooled column p90: its type has fewer than `WORK_TYPE_MIN_RUNS` (5) completed visits of the column in range. */
  p90Pooled: boolean;
  /** The wait open now, or null when nothing is waited on. */
  wait: {
    /** What it waits on. */
    cause: WaitCause;
    /** When the wait began. */
    since: string;
    /** Minutes waited so far. */
    minutes: number;
  } | null;
}
/**
 * One flow-board column with its cards and its past age percentiles.
 *
 * @example
 * ```ts
 * import { type FlowColumnReport, metricsReport } from "werkmeister-core/sdk";
 *
 * const board: FlowColumnReport[] = (await metricsReport()).board;
 * for (const col of board) console.log(col.column, col.wip, col.p90Minutes);
 * ```
 */
export interface FlowColumnReport {
  /** Which column. */
  column: FlowColumn;
  /** Cards in it now. */
  wip: number;
  /** Median minutes of the column's completed visits that ended in the range, or null with none. */
  p50Minutes: number | null;
  /** 90th-percentile minutes of those visits, or null with none. */
  p90Minutes: number | null;
  /** How many completed visits p50/p90 come from. */
  count: number;
  /**
   * What fills it, in flow order (`SW-1211`): ICM stages in working, PR steps in pr-open and awaiting-release.
   * Empty for ready, for PRs with no logged step, and for working over more than one work type, whose stages differ.
   */
  steps: FlowStep[];
  /** Its open cards, oldest first. */
  cards: FlowCard[];
}
/**
 * Summed usage of some `usage.json` snapshots.
 *
 * @example
 * ```ts
 * import { metricsReport, type UsageRollup } from "werkmeister-core/sdk";
 *
 * const usage: UsageRollup = (await metricsReport({ range: "30d" })).usage;
 * console.log(usage.workspaces, usage.estUsd, usage.turns);
 * ```
 */
export interface UsageRollup {
  /** How many snapshots. */
  workspaces: number;
  /** Their summed estimated cost in USD, or null when none has one. */
  estUsd: number | null;
  /** Snapshots with no cost estimate. */
  costUnknown: number;
  /** Their summed tokens. */
  tokens: UsageTotals;
  /** Cache reads ÷ (input + cache creation + cache reads), or null with no input tokens. */
  cacheReadShare: number | null;
  /** Summed active minutes. */
  activeMinutes: number;
  /** Summed wall-clock minutes. */
  wallClockMinutes: number;
  /** Summed turns. */
  turns: number;
}

/**
 * Tokens and estimated cost per model.
 *
 * @example
 * ```ts
 * import { metricsReport, type ModelRollup } from "werkmeister-core/sdk";
 *
 * const byModel: ModelRollup = (await metricsReport()).usage.byModel;
 * for (const [model, m] of Object.entries(byModel)) console.log(model, m.tokens.output, m.estUsd);
 * ```
 */
export type ModelRollup = Record<
  string,
  {
    /** That model's summed tokens. */
    tokens: UsageTotals;
    /** Its summed estimated cost in USD, or null when no snapshot priced it. */
    estUsd: number | null;
  }
>;

/**
 * Cycle and lead time of one ticket whose PR merged in the range.
 *
 * @example
 * ```ts
 * import { metricsReport, type TicketTimes } from "werkmeister-core/sdk";
 *
 * const tickets: TicketTimes[] = (await metricsReport({ range: "30d" })).tickets;
 * for (const t of tickets) console.log(t.ticket, t.cycleMinutes, t.leadMinutes);
 * ```
 */
export interface TicketTimes {
  /** The tracker key, or the workspace name when there is none. */
  ticket: string;
  /** The workspace folder name. */
  workspace: string;
  /** The workspace's first Claude turn, where lead starts, and cycle when `inProgressAt` is null. */
  firstTurn: string;
  /** The workspace's earliest `issue.start`, where cycle starts, or null with none. */
  inProgressAt: string | null;
  /** Its last PR merge. */
  mergedAt: string;
  /** Its last release, or null when the repo ships with no tag. */
  releasedAt: string | null;
  /** Minutes from `inProgressAt` (else the first turn) to the merge. */
  cycleMinutes: number;
  /** Minutes from the first turn to the release, or to the merge when the repo ships with no tag. */
  leadMinutes: number;
  /** The run's work type, `unknown` when nothing recorded it (`SW-1212`). */
  workType: string;
}
/**
 * Nearest-rank percentiles, null with no values.
 *
 * @example
 * ```ts
 * import { metricsReport, type Percentiles } from "werkmeister-core/sdk";
 *
 * const cycle: Percentiles = (await metricsReport()).cycle;
 * console.log(cycle.p50Minutes, cycle.p90Minutes);
 * ```
 */
export interface Percentiles {
  /** The median, in minutes. */
  p50Minutes: number | null;
  /** The 90th percentile, in minutes. */
  p90Minutes: number | null;
}
/** Below this many values a work type's column p90 falls back to the pooled one, and its bar is drawn faded (SW-1212). */
export const WORK_TYPE_MIN_RUNS = 5;
/**
 * One column's segment of a work type's "where the time goes" bar.
 *
 * @example
 * ```ts
 * import { metricsReport, type WorkTypeColumn } from "werkmeister-core/sdk";
 *
 * const { byWorkType } = await metricsReport();
 * const columns: WorkTypeColumn[] = byWorkType.feature?.columns ?? [];
 * for (const c of columns) console.log(c.column, c.p50Minutes, c.count);
 * ```
 */
export interface WorkTypeColumn extends Percentiles {
  /** Which column. */
  column: FlowColumn;
  /** Completed visits of the column in range. */
  count: number;
  /** What fills it for this type, as on the board (`SW-1211`). */
  steps: FlowStep[];
}
/**
 * Every flow metric over one work type's runs alone (`SW-1212`).
 *
 * @example
 * ```ts
 * import { metricsReport, type WorkTypeSlice } from "werkmeister-core/sdk";
 *
 * const { byWorkType } = await metricsReport();
 * const slices: [string, WorkTypeSlice][] = Object.entries(byWorkType);
 * for (const [type, s] of slices) console.log(type, s.runs, s.fewRuns, s.cycle.p50Minutes);
 * ```
 */
export interface WorkTypeSlice {
  /** Runs of this type whose last PR merged in range: the bar's `n`. */
  runs: number;
  /** `runs` below `WORK_TYPE_MIN_RUNS` (5): drawn faded with a "few runs" note. */
  fewRuns: boolean;
  /** Percentiles of its tickets' cycle minutes. */
  cycle: Percentiles;
  /** Percentiles of its tickets' lead minutes. */
  lead: Percentiles;
  /** The four columns in flow order. */
  columns: WorkTypeColumn[];
  /** The columns' p50s summed: the bar's end, not the median cycle time. */
  sumOfMediansMinutes: number;
  /** Seconds waited, by cause. */
  waits: WaitSeconds;
  /** Its runs closed in range. */
  usage: UsageRollup;
}
/**
 * How often sessions loaded a standard before the first edit it governs (`SW-1683`).
 *
 * @example
 * ```ts
 * import { metricsReport, type StandardLoadCounts } from "werkmeister-core/sdk";
 *
 * const { standards } = await metricsReport({ range: "30d" });
 * const testing: StandardLoadCounts | undefined = standards["testing"];
 * if (testing) console.log(`${testing.before} of ${testing.sessions} in time`);
 * ```
 */
export interface StandardLoadCounts {
  /** Sessions that edited a file it governs: `before + after + never`. */
  sessions: number;
  /** Loaded before the first such edit: in time. */
  before: number;
  /** First loaded after it. */
  after: number;
  /** Not loaded at all. */
  never: number;
  /** Sessions with such an edit after a compaction that followed the last load. */
  compacted: number;
  /** Sessions with no such edit, in none of the other counts. */
  noEdits: number;
}
/**
 * What {@link metricsReport} returns.
 *
 * @example
 * ```ts
 * import { type MetricsReport, metricsReport } from "werkmeister-core/sdk";
 *
 * const report: MetricsReport = await metricsReport();
 * const stuck = report.board.flatMap((col) => col.cards.filter((c) => c.overP90));
 * console.log(stuck.map((c) => c.workspace));
 * ```
 */
export interface MetricsReport {
  /** The range asked for. */
  range: MetricsRange;
  /** The work type asked for: the report covers only its runs. Null for all. */
  workType: string | null;
  /** Each work type with a run in the input, sliced alone; from every run whatever `workType` is. */
  byWorkType: Record<string, WorkTypeSlice>;
  /** The range's start, or null for `all`. */
  from: string | null;
  /** The range's end: now. */
  to: string;
  /** The four columns: working, ready, pr-open, awaiting-release. */
  board: FlowColumnReport[];
  /** ISO weeks (Monday, UTC) from the range's start to now, oldest first. */
  waitsByWeek: {
    /** The week's Monday, `YYYY-MM-DD`. */
    week: string;
    /** Seconds waited in it, by the week the wait ended. */
    seconds: WaitSeconds;
    /** The part of `seconds.pr` and `seconds.release` whose PRs have logged steps, by step (`SW-1211`). */
    steps: Record<WaitStep, number>;
  }[];
  /**
   * Active agent minutes per UTC day from the range's start (snapped to midnight; for `all`, the
   * first counted day) to today, oldest first, no gaps. A session counts wholly on its first
   * turn's day; a closed run whose `usage.json` has no session list counts wholly on its close day.
   */
  agentByDay: {
    /** The day, `YYYY-MM-DD`. */
    day: string;
    /** Active minutes of the sessions whose first turn fell on it. */
    activeMinutes: number;
  }[];
  /** Seconds waited over the whole range. */
  waits: WaitSeconds;
  /** Tickets whose last PR merged in the range, oldest merge first. */
  tickets: TicketTimes[];
  /** Percentiles of `tickets` cycle minutes. */
  cycle: Percentiles;
  /** Percentiles of `tickets` lead minutes. */
  lead: Percentiles;
  /** Deployment frequency: distinct (repo, tag) `release`s in the range, and per ISO week. */
  releases: {
    /** Releases in the range. */
    total: number;
    /** ISO weeks (Monday, UTC), oldest first. */
    byWeek: {
      /** The week's Monday, `YYYY-MM-DD`. */
      week: string;
      /** Releases first shipped that week. */
      count: number;
    }[];
  };
  /** Workspaces whose `usage.json` closedAt is in the range. */
  usage: UsageRollup & {
    /** Per person: the git author of the record branch, cached by `metrics rebuild`; `"unknown"` before one. `lead` covers their `tickets`. */
    byPerson: Record<
      string,
      UsageRollup & {
        /** Percentiles of that person's `tickets` lead minutes. */
        lead: Percentiles;
      }
    >;
    /** Per tracker project: the ticket key's prefix, `"none"` without a ticket. */
    byProject: Record<string, UsageRollup>;
    /** Per model, from each snapshot's `byModel`. */
    byModel: ModelRollup;
  };
  /** The asked-for workspace's current run, oldest first; only when `metricsReport` got a `workspace`. */
  timeline?: TimelineEvent[];
  /** That workspace's PRs step by step, beside `timeline` (`SW-1211`). */
  timelineSteps?: TimelineStep[];
  /** Gate first-pass rate over workspaces whose first finished gate run (exit ≠ 75) ended in the range. */
  gate: {
    /** `passed ÷ workspaces`, or null with none. */
    firstPassRate: number | null;
    /** Workspaces whose first finished run exited 0. */
    passed: number;
    /** Workspaces with a finished run. */
    workspaces: number;
  };
  /** Per coding standard, over the sessions of closed workspaces that ended in the range (`SW-1683`). */
  standards: Record<
    string,
    StandardLoadCounts & {
      /** The same counts per context strategy: `icm`, `jit`. */
      byStrategy: Record<string, StandardLoadCounts>;
    }
  >;
}

/**
 * One event of a workspace's current run, for its Flow timeline.
 *
 * @example
 * ```ts
 * import { metricsReport, type TimelineEvent } from "werkmeister-core/sdk";
 *
 * const { timeline } = await metricsReport({ workspace: "my-workspace" });
 * const events: TimelineEvent[] = timeline ?? [];
 * for (const e of events) console.log(e.at, e.event, e.stage ?? e.pr ?? "");
 * ```
 */
export interface TimelineEvent {
  /** When it happened. */
  at: string;
  /** start (the run's first turn), stage.done, ask, answer, queue.wait, queue.admit, gate.start, gate.end, pr.open, pr.merged or release. */
  event: string;
  /** stage.done: the stage. */
  stage?: string;
  /** answer, queue.admit: seconds waited before `at`. */
  waitedS?: number;
  /** gate.end: the exit code (75 = retry later). */
  exit?: number;
  /** pr.open, pr.merged, release: the PR URL. */
  pr?: string;
}
const TIMELINE_EVENTS: readonly string[] = [
  "stage.done",
  "ask",
  "answer",
  "queue.wait",
  "queue.admit",
  "gate.start",
  "gate.end",
  "pr.open",
  "pr.merged",
  "release",
];

export interface OpenWorkspace {
  workspace: string;
  ticket: string | null;
  lifecycle: "working" | "ready" | "pr-open" | "merged";
  stage: IcmStage | null;
  firstTurn: string | null;
  /** The newest PR-file edit: when a ready card has no gate run yet, the approval. */
  prFileAt: string | null;
  /** The URLs of its PRs open now (`SW-1211`). */
  openPrs?: string[];
  /** The oldest open ask of a live session. */
  askAt: string | null;
  waitingSince: string | null;
  /** Its `workspace.yml` work_type, or null. */
  workType?: string | null;
  /** Its sessions' first turns and active minutes, for `agentByDay`. */
  sessions?: { firstTurn: string | null; activeMinutes: number | null }[];
}
export type UsageRow = Pick<
  UsageSnapshot,
  | "workspace"
  | "ticket"
  | "closedAt"
  | "firstTurn"
  | "estUsd"
  | "totals"
  | "activeMinutes"
  | "wallClockMinutes"
  | "turns"
> &
  Partial<
    Pick<
      UsageSnapshot,
      "outcome" | "stages" | "byModel" | "werkmeister" | "sessions" | "unstagedTokens"
    >
  > & {
    /** The record branch's git author email, from the `metrics rebuild` cache (SW-1104). */
    by?: string;
    /** The record branch's `workspace.yml` work_type, from the `metrics rebuild` cache (SW-1212). */
    work_type?: string;
    /** Problem rows in the run's `postmortem.md` (SW-403); null with none or unparsed. */
    postmortemProblems?: number | null;
  };
export interface FlowInput {
  events: Record<string, unknown>[];
  open: OpenWorkspace[];
  usages: UsageRow[];
}

const DAY_MS = 86_400_000;
const COLUMNS: FlowColumn[] = ["working", "ready", "pr-open", "awaiting-release"];
const COLUMN_OF: Record<OpenWorkspace["lifecycle"], FlowColumn> = {
  working: "working",
  ready: "ready",
  "pr-open": "pr-open",
  merged: "awaiting-release",
};
const ms = (t: string) => Date.parse(t);
const minutes = (a: string, b: string) => Math.round((ms(b) - ms(a)) / 60_000);
const zeroWaits = (): WaitSeconds => ({ person: 0, capacity: 0, pr: 0, gateRetry: 0, release: 0 });
const PR_STEPS: readonly WaitStep[] = ["draft", "ci", "review", "approved", "queue"];
const RELEASE_STEPS: readonly WaitStep[] = ["batch", "releasing"];

/** Nearest-rank percentile; null for no values. */
function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(p * sorted.length) - 1] ?? null;
}
const percentiles = (values: number[]): Percentiles => ({
  p50Minutes: percentile(values, 0.5),
  p90Minutes: percentile(values, 0.9),
});

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const group = out.get(k);
    if (group) group.push(r);
    else out.set(k, [r]);
  }
  return out;
}

/** Summed cost, tokens, minutes and turns of *rows*. */
function usageRollup(rows: UsageRow[]): UsageRollup {
  const tokens = zeroTokens();
  for (const u of rows) addTokens(tokens, u.totals);
  const priced = rows.filter((u) => u.estUsd != null);
  const inputSide = tokens.input + tokens.cacheCreation + tokens.cacheRead;
  const sum = (f: (u: UsageRow) => number | null | undefined) =>
    rows.reduce((a, u) => a + (f(u) ?? 0), 0);
  return {
    workspaces: rows.length,
    estUsd: priced.length ? priced.reduce((a, u) => a + (u.estUsd ?? 0), 0) : null,
    costUnknown: rows.length - priced.length,
    tokens,
    cacheReadShare: inputSide ? tokens.cacheRead / inputSide : null,
    activeMinutes: sum((u) => u.activeMinutes),
    wallClockMinutes: sum((u) => u.wallClockMinutes),
    turns: sum((u) => u.turns),
  };
}

/** Tokens and cost per model over *rows*' `byModel`. */
function modelRollup(rows: UsageRow[]): ModelRollup {
  const byModel: ModelRollup = {};
  for (const u of rows)
    for (const m of u.byModel ?? []) {
      const row = (byModel[m.model] ??= { tokens: zeroTokens(), estUsd: null });
      addTokens(row.tokens, m.totals);
      if (m.estUsd != null) row.estUsd = (row.estUsd ?? 0) + m.estUsd;
    }
  return byModel;
}

/** Counts over `standard.load` *rows* of one standard. */
function loadCounts(rows: Record<string, unknown>[]): StandardLoadCounts {
  const edited = rows.filter((r) => Number(r["edits"]) > 0);
  const count = (loaded: string) => edited.filter((r) => r["loaded"] === loaded).length;
  return {
    sessions: edited.length,
    before: count("before"),
    after: count("after"),
    never: count("never"),
    compacted: edited.filter((r) => Number(r["stale_edits"]) > 0).length,
    noEdits: rows.length - edited.length,
  };
}

/** The Monday (UTC) of *t*'s ISO week, as YYYY-MM-DD. */
function weekOf(t: number): string {
  const d = new Date(t);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

const min = (a: string | undefined, b: string) => (a === undefined || ms(b) < ms(a) ? b : a);
const max = (a: string | undefined, b: string) => (a === undefined || ms(b) > ms(a) ? b : a);

interface Timeline {
  ticket?: string;
  firstGateStart?: string;
  firstOpen?: string;
  lastMerged?: string;
  lastRelease?: string;
  /** The first gate.end with exit ≠ 75, the first-pass run. */
  firstFinished?: { at: string; exit: number };
}

/** Racing `pr watch` / `pr status` writers can log one `pr.open` / `pr.merged` / `release` / `release.queue` twice (SW-997): keep the first per (event, pr), and per id for a PR step. */
function firstPerPr(): (e: Record<string, unknown>) => boolean {
  const seen = new Set<string>();
  return (e) => {
    const pr = e["pr"];
    const once = ["pr.open", "pr.merged", "release", "release.queue"].includes(String(e["event"]));
    if (!e["id"] && (!once || !pr)) return true;
    const key = `${e["event"]}|${e["id"] ?? pr}`;
    return !seen.has(key) && !!seen.add(key);
  };
}

/**
 * Each workspace's first turn (an open workspace's own run wins over a closed run of its name),
 * where each run's events start, and *input*'s events of those runs, oldest first, with doubled
 * `pr.*` / `release` lines dropped.
 */
function runEvents(input: FlowInput): {
  firstTurn: Map<string, string>;
  runStart: Map<string, string>;
  events: Record<string, unknown>[];
} {
  const firstTurn = new Map<string, string>();
  for (const u of input.usages) if (u.firstTurn) firstTurn.set(u.workspace, u.firstTurn);
  for (const o of input.open) if (o.firstTurn) firstTurn.set(o.workspace, o.firstTurn);
  // Events before this belong to another run: a closed run's first turn, or, for an open
  // workspace, the close-out of an earlier run of its name. Not the open run's first turn: its
  // oldest transcripts may be pruned, and its own early events must stay.
  const runStart = new Map<string, string>();
  for (const u of input.usages) if (u.firstTurn) runStart.set(u.workspace, u.firstTurn);
  for (const o of input.open) {
    const closed = input.usages
      .filter((u) => u.workspace === o.workspace)
      .reduce<string | undefined>((a, u) => max(a, u.closedAt), undefined);
    if (closed) runStart.set(o.workspace, closed);
    else runStart.delete(o.workspace);
  }
  const events = input.events
    .filter((e) => {
      const at = String(e["at"]);
      if (Number.isNaN(ms(at))) return false;
      // shortcut: events are keyed by workspace name; two closed runs of one name with only one usage.json mix. Match commits (stageDoneTimes) if that bites.
      const start = runStart.get(String(e["workspace"]));
      return !start || ms(at) >= ms(start);
    })
    .sort((a, b) => ms(String(a["at"])) - ms(String(b["at"])))
    .filter(firstPerPr());
  return { firstTurn, runStart, events };
}

type FlowCore = Omit<MetricsReport, "workType" | "byWorkType">;

/**
 * Each workspace's work type, last wins: the rebuild cache, then create/init lines, then an open
 * workspace's own workspace.yml (SW-1212). Keyed by name, as {@link runEvents} is.
 */
function workTypes(input: FlowInput): Map<string, string> {
  const out = new Map<string, string>();
  for (const u of [...input.usages].sort((a, b) => ms(a.closedAt) - ms(b.closedAt)))
    if (u.work_type) out.set(u.workspace, u.work_type);
  for (const e of [...input.events].sort((a, b) => ms(String(a["at"])) - ms(String(b["at"]))))
    if (
      (e["event"] === "workspace.create" || e["event"] === "workspace.init") &&
      typeof e["work_type"] === "string"
    )
      out.set(String(e["workspace"]), e["work_type"]);
  for (const o of input.open) if (o.workType) out.set(o.workspace, o.workType);
  return out;
}

/** *input* cut to the runs of *type*. */
function sliceInput(input: FlowInput, types: Map<string, string>, type: string): FlowInput {
  const of = (ws: unknown) => (types.get(String(ws)) ?? WORK_TYPE_UNKNOWN) === type;
  return {
    events: input.events.filter((e) => of(e["workspace"])),
    open: input.open.filter((o) => of(o.workspace)),
    usages: input.usages.filter((u) => of(u.workspace)),
  };
}

/**
 * The report for *input* over *range*, as of *now*, over *workType*'s runs only when given. Pure: the
 * formulas of § Definitions. `byWorkType` runs the same formulas over each type's runs alone, and a
 * card is red against its own type's column p90, or the pooled one below {@link WORK_TYPE_MIN_RUNS}.
 */
export function flowMetrics(
  input: FlowInput,
  range: MetricsRange,
  now: Date,
  workspace?: string,
  workType?: string,
): MetricsReport {
  const types = workTypes(input);
  const typeOf = (ws: string) => types.get(ws) ?? WORK_TYPE_UNKNOWN;
  const core = (i: FlowInput) => flowCore(i, range, now, typeOf, workspace);
  const pooled = core(input);
  const names = [
    ...input.events.flatMap((e) => (typeof e["workspace"] === "string" ? [e["workspace"]] : [])),
    ...[...input.open, ...input.usages].map((r) => r.workspace),
  ];
  const own = new Map<string, FlowCore>();
  for (const t of new Set(names.map(typeOf))) own.set(t, core(sliceInput(input, types, t)));
  const base = workType ? (own.get(workType) ?? core(sliceInput(input, types, workType))) : pooled;
  for (const col of base.board)
    for (const c of col.cards) {
      const mine = own.get(c.workType)?.board.find((b) => b.column === col.column);
      c.p90Pooled = !mine || mine.count < WORK_TYPE_MIN_RUNS;
      const p90 = c.p90Pooled
        ? pooled.board.find((b) => b.column === col.column)?.p90Minutes
        : mine?.p90Minutes;
      c.overP90 = c.ageMinutes !== null && p90 != null && c.ageMinutes > p90;
    }
  const byWorkType: Record<string, WorkTypeSlice> = {};
  for (const [t, r] of [...own].sort(([a], [b]) => a.localeCompare(b))) {
    const { byPerson: _p, byProject: _j, byModel: _m, ...usage } = r.usage;
    const columns = r.board.map(({ column, count, p50Minutes, p90Minutes, steps }) => ({
      column,
      count,
      p50Minutes,
      p90Minutes,
      steps,
    }));
    byWorkType[t] = {
      runs: r.tickets.length,
      fewRuns: r.tickets.length < WORK_TYPE_MIN_RUNS,
      cycle: r.cycle,
      lead: r.lead,
      columns,
      sumOfMediansMinutes: columns.reduce((a, c) => a + (c.p50Minutes ?? 0), 0),
      waits: r.waits,
      usage,
    };
  }
  return { ...base, workType: workType ?? null, byWorkType };
}

function flowCore(
  input: FlowInput,
  range: MetricsRange,
  now: Date,
  typeOf: (ws: string) => string,
  workspace?: string,
): FlowCore {
  const to = now.getTime();
  const from = range === "all" ? null : to - Number.parseInt(range, 10) * DAY_MS;
  const inRange = (t: string | undefined | null): t is string =>
    !!t && ms(t) <= to && (from === null || ms(t) >= from);
  const { firstTurn, runStart, events } = runEvents(input);

  const tl = new Map<string, Timeline>();
  const waitAt: { cause: WaitCause; at: string; s: number }[] = [];
  const opened = new Map<string, string>();
  const merged = new Map<string, string>();
  const released = new Map<string, string>();
  const gateStart = new Map<string, string>();
  for (const e of events) {
    const at = String(e["at"]);
    const ws = String(e["workspace"]);
    let t = tl.get(ws);
    if (!t) {
      t = {};
      tl.set(ws, t);
    }
    if (typeof e["ticket"] === "string") t.ticket ??= e["ticket"];
    const pr = String(e["pr"] ?? "");
    switch (e["event"]) {
      case "answer":
        waitAt.push({ cause: "person", at, s: Number(e["waited_s"]) || 0 });
        break;
      case "queue.admit":
        waitAt.push({ cause: "capacity", at, s: Number(e["waited_s"]) || 0 });
        break;
      case "gate.start":
        t.firstGateStart ??= at;
        gateStart.set(String(e["run"]), at);
        break;
      case "gate.end": {
        const exit = Number(e["exit"]);
        const start = gateStart.get(String(e["run"]));
        if (exit === 75 && start)
          waitAt.push({ cause: "gateRetry", at, s: (ms(at) - ms(start)) / 1000 });
        if (exit !== 75) t.firstFinished ??= { at, exit };
        break;
      }
      case "pr.open":
        t.firstOpen = min(t.firstOpen, at);
        opened.set(pr, min(opened.get(pr), at));
        break;
      case "pr.merged": {
        t.lastMerged = max(t.lastMerged, at);
        merged.set(pr, at);
        const open = opened.get(pr);
        if (open) waitAt.push({ cause: "pr", at, s: (ms(at) - ms(open)) / 1000 });
        break;
      }
      case "release": {
        t.lastRelease = max(t.lastRelease, at);
        released.set(pr, at);
        const m = merged.get(pr);
        if (m) waitAt.push({ cause: "release", at, s: (ms(at) - ms(m)) / 1000 });
        break;
      }
    }
  }

  // Each workspace's earliest issue.start, where cycle starts (SW-1034). It can precede the first
  // turn, which the filter above drops for a closed run, so its floor is an earlier run's close-out.
  const inProgress = new Map<string, string>();
  for (const e of input.events) {
    const at = String(e["at"]);
    if (e["event"] !== "issue.start" || Number.isNaN(ms(at))) continue;
    const ws = String(e["workspace"]);
    const turn = firstTurn.get(ws);
    const floor = input.open.some((o) => o.workspace === ws)
      ? runStart.get(ws)
      : input.usages.reduce<string | undefined>(
          (a, u) =>
            u.workspace === ws && u.closedAt && turn && ms(u.closedAt) < ms(turn)
              ? max(a, u.closedAt)
              : a,
          undefined,
        );
    if (!floor || ms(at) >= ms(floor)) inProgress.set(ws, min(inProgress.get(ws), at));
  }

  // Waits by cause, bucketed by the ISO week of the event that ends them.
  const waits = zeroWaits();
  const byWeek = new Map<string, WaitSeconds>();
  const counted = waitAt.filter((w) => inRange(w.at));
  const firstWeek =
    from !== null ? from : counted.length ? Math.min(...counted.map((w) => ms(w.at))) : null;
  if (firstWeek !== null)
    for (let d = ms(weekOf(firstWeek)); d <= to; d += 7 * DAY_MS)
      byWeek.set(weekOf(d), zeroWaits());
  for (const w of counted) {
    const s = Math.round(w.s);
    waits[w.cause] += s;
    const week = byWeek.get(weekOf(ms(w.at)));
    if (week) week[w.cause] += s;
  }

  // SW-1211: each column's own steps. A PR's count when it merges and when it's released, as its waits do.
  const stepMinutes = new Map<string, number[]>();
  const addStep = (step: string, t: number) => {
    const all = stepMinutes.get(step) ?? [];
    stepMinutes.set(step, all);
    all.push(Math.round(t / 60_000));
  };
  const stepsOf = (names: readonly string[]): FlowStep[] =>
    names.flatMap((step) => {
      const all = stepMinutes.get(step);
      return all ? [{ step, count: all.length, ...percentiles(all) }] : [];
    });
  const weekSteps = new Map(
    [...byWeek.keys()].map((w) => [
      w,
      Object.fromEntries([...PR_STEPS, ...RELEASE_STEPS].map((s) => [s, 0])) as Record<
        WaitStep,
        number
      >,
    ]),
  );
  const prs = groupBy(
    events.filter((e) => typeof e["pr"] === "string"),
    (e) => String(e["pr"]),
  );
  for (const [pr, own] of prs)
    for (const [end, spans] of [
      [merged.get(pr), prSpans(own, null)],
      [released.get(pr), releaseSpans(own)],
    ] as const) {
      if (!inRange(end)) continue;
      const total = new Map<WaitStep, number>();
      for (const s of spans) total.set(s.step, (total.get(s.step) ?? 0) + s.to - s.from);
      const week = weekSteps.get(weekOf(ms(end)));
      for (const [step, t] of total) {
        addStep(step, t);
        if (week) week[step] += Math.round(t / 1000);
      }
    }
  const stageNames = new Set<string>();
  const stagedTypes = new Set<string>();
  for (const [ws, own] of groupBy(events, (e) => String(e["workspace"])))
    for (const [stage, { ms: t, end }] of stageTimes(own, firstTurn.get(ws))) {
      if (!inRange(end)) continue;
      stageNames.add(stage);
      stagedTypes.add(typeOf(ws));
      addStep(stage, t);
    }
  const steps: Record<FlowColumn, FlowStep[]> = {
    // Stages of two work types are different work, even under one name.
    working: stagedTypes.size > 1 ? [] : stepsOf([...stageNames].sort()),
    ready: [],
    "pr-open": stepsOf(PR_STEPS),
    "awaiting-release": stepsOf(RELEASE_STEPS),
  };

  // Completed column visits, for each column's p50/p90.
  const onBoard = new Map(
    input.open.map((o) => [o.workspace, COLUMNS.indexOf(COLUMN_OF[o.lifecycle])]),
  );
  const visits: Record<FlowColumn, number[]> = {
    working: [],
    ready: [],
    "pr-open": [],
    "awaiting-release": [],
  };
  for (const ws of new Set([...tl.keys(), ...firstTurn.keys()])) {
    const t = tl.get(ws) ?? {};
    const spans: [FlowColumn, string | undefined, string | undefined][] = [
      ["working", firstTurn.get(ws), t.firstGateStart],
      ["ready", t.firstGateStart, t.firstOpen],
      ["pr-open", t.firstOpen, t.lastMerged],
      ["awaiting-release", t.lastMerged, t.lastRelease],
    ];
    // A card still on the board has completed only the columns before its current one.
    const current = onBoard.get(ws) ?? COLUMNS.length;
    for (const [col, start, end] of spans)
      if (start && inRange(end) && COLUMNS.indexOf(col) < current)
        visits[col].push(minutes(start, end));
  }

  const nowIso = now.toISOString();
  const board: FlowColumnReport[] = COLUMNS.map((column) => {
    const { p50Minutes, p90Minutes } = percentiles(visits[column]);
    const cards = input.open
      .filter((o) => COLUMN_OF[o.lifecycle] === column)
      .map((o): FlowCard => {
        const t = tl.get(o.workspace) ?? {};
        const enteredAt =
          {
            working: o.firstTurn,
            ready: t.firstGateStart ?? o.prFileAt,
            "pr-open": t.firstOpen,
            "awaiting-release": t.lastMerged,
          }[column] ?? null;
        const ageMinutes = enteredAt ? minutes(enteredAt, nowIso) : null;
        const since: [WaitCause, string | null | undefined][] = [
          ["person", o.askAt],
          ["capacity", o.waitingSince],
          ["pr", column === "pr-open" ? t.firstOpen : null],
          ["release", column === "awaiting-release" ? t.lastMerged : null],
        ];
        const open = since.find(([, s]) => s);
        return {
          workspace: o.workspace,
          ticket: o.ticket ?? t.ticket ?? null,
          stage: column === "working" ? o.stage : null,
          enteredAt,
          ageMinutes,
          // Set per work type by flowMetrics.
          overP90: false,
          workType: typeOf(o.workspace),
          p90Pooled: false,
          wait: open?.[1]
            ? { cause: open[0], since: open[1], minutes: minutes(open[1], nowIso) }
            : null,
        };
      })
      .sort((a, b) => (b.ageMinutes ?? -1) - (a.ageMinutes ?? -1));
    return {
      column,
      wip: cards.length,
      p50Minutes,
      p90Minutes,
      count: visits[column].length,
      steps: steps[column],
      cards,
    };
  });

  const ticketOf = new Map<string, string>();
  for (const u of input.usages) if (u.ticket) ticketOf.set(u.workspace, u.ticket);
  for (const o of input.open) if (o.ticket) ticketOf.set(o.workspace, o.ticket);
  const tickets: TicketTimes[] = [];
  for (const [ws, t] of tl) {
    const start = firstTurn.get(ws);
    if (!start || !inRange(t.lastMerged)) continue;
    const releasedAt = t.lastRelease ?? null;
    const inProgressAt = inProgress.get(ws) ?? null;
    tickets.push({
      ticket: t.ticket ?? ticketOf.get(ws) ?? ws,
      workspace: ws,
      firstTurn: start,
      inProgressAt,
      mergedAt: t.lastMerged,
      releasedAt,
      cycleMinutes: minutes(inProgressAt ?? start, t.lastMerged),
      leadMinutes: minutes(start, releasedAt ?? t.lastMerged),
      workType: typeOf(ws),
    });
  }
  tickets.sort((a, b) => ms(a.mergedAt) - ms(b.mergedAt));

  const closed = input.usages.filter((u) => inRange(u.closedAt));
  const personOf = new Map(input.usages.map((u) => [u.workspace, u.by ?? "unknown"]));
  const byPerson: MetricsReport["usage"]["byPerson"] = {};
  for (const [person, rows] of groupBy(closed, (u) => u.by ?? "unknown"))
    byPerson[person] = {
      ...usageRollup(rows),
      lead: percentiles(
        tickets.filter((t) => personOf.get(t.workspace) === person).map((t) => t.leadMinutes),
      ),
    };
  const byProject: MetricsReport["usage"]["byProject"] = {};
  for (const [project, rows] of groupBy(
    closed,
    (u) => /^([A-Z][A-Z0-9]*)-\d+$/.exec(u.ticket ?? "")?.[1] ?? "none",
  ))
    byProject[project] = usageRollup(rows);

  // Deployment frequency (SW-1104): distinct (repo, tag) releases, by the week each first shipped.
  const releaseAt = new Map<string, string>();
  for (const e of events)
    if (e["event"] === "release" && inRange(String(e["at"]))) {
      const key = `${String(e["pr"]).replace(/\/pull\/\d+$/, "")}|${e["tag"]}`;
      releaseAt.set(key, min(releaseAt.get(key), String(e["at"])));
    }
  const releaseWeeks = new Map([...byWeek.keys()].map((w): [string, number] => [w, 0]));
  for (const at of releaseAt.values()) {
    const w = weekOf(ms(at));
    releaseWeeks.set(w, (releaseWeeks.get(w) ?? 0) + 1);
  }

  const finished = [...tl.values()].flatMap((t) =>
    t.firstFinished && inRange(t.firstFinished.at) ? [t.firstFinished] : [],
  );
  const passed = finished.filter((f) => f.exit === 0).length;

  // The last line per session and standard: a close-out that failed before usage.json logs them again.
  const loads = new Map<string, Record<string, unknown>>();
  for (const e of events)
    if (e["event"] === "standard.load" && inRange(String(e["at"])))
      loads.set(`${e["session"]}|${e["standard"]}`, e);
  const byStandard = [...groupBy([...loads.values()], (e) => String(e["standard"]))];

  // shortcut: a session crossing midnight counts on its start day; split activeSpans per day
  // if a day's bar needs to be exact.
  const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);
  type Worked = { firstTurn: string | null; activeMinutes: number | null };
  const sessions = [
    // A reused name's folder still holds the earlier run's transcripts, already in its usage.json.
    ...input.open.flatMap((o) => {
      const start = runStart.get(o.workspace);
      return (o.sessions ?? []).filter(
        (s) => !start || (s.firstTurn !== null && ms(s.firstTurn) >= ms(start)),
      );
    }),
    // shortcut: a snapshot with no session list counts wholly on its close day; fine once
    // pre-sessions snapshots age out of the ranges people look at.
    ...input.usages.flatMap<Worked>(
      (u) => u.sessions ?? [{ firstTurn: u.closedAt, activeMinutes: u.activeMinutes }],
    ),
  ];
  const worked = sessions.flatMap((s) =>
    s.firstTurn && s.activeMinutes && ms(s.firstTurn) <= to
      ? [{ t: ms(s.firstTurn), m: s.activeMinutes }]
      : [],
  );
  const firstDay =
    from !== null
      ? ms(dayOf(from))
      : worked.length
        ? ms(dayOf(Math.min(...worked.map((w) => w.t))))
        : null;
  const agentDays = new Map<string, number>();
  if (firstDay !== null) for (let d = firstDay; d <= to; d += DAY_MS) agentDays.set(dayOf(d), 0);
  for (const w of worked) {
    const day = dayOf(w.t);
    if (agentDays.has(day)) agentDays.set(day, (agentDays.get(day) ?? 0) + w.m);
  }

  return {
    range,
    from: from === null ? null : new Date(from).toISOString(),
    to: nowIso,
    board,
    waitsByWeek: [...byWeek].map(([week, seconds]) => ({
      week,
      seconds,
      steps: weekSteps.get(week) as Record<WaitStep, number>,
    })),
    agentByDay: [...agentDays].map(([day, activeMinutes]) => ({ day, activeMinutes })),
    waits,
    tickets,
    cycle: percentiles(tickets.map((t) => t.cycleMinutes)),
    lead: percentiles(tickets.map((t) => t.leadMinutes)),
    releases: {
      total: releaseAt.size,
      byWeek: [...releaseWeeks]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([week, count]) => ({ week, count })),
    },
    usage: { ...usageRollup(closed), byPerson, byProject, byModel: modelRollup(closed) },
    gate: {
      firstPassRate: finished.length ? passed / finished.length : null,
      passed,
      workspaces: finished.length,
    },
    standards: Object.fromEntries(
      byStandard
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, rows]) => {
          const strategies = [...groupBy(rows, (e) => String(e["strategy"]))];
          const byStrategy = Object.fromEntries(strategies.map(([s, own]) => [s, loadCounts(own)]));
          return [name, { ...loadCounts(rows), byStrategy }];
        }),
    ),
    ...(workspace === undefined
      ? {}
      : {
          timeline: timelineOf(events, workspace, firstTurn.get(workspace)),
          timelineSteps: [...prs].flatMap(([pr, own]) => {
            if (own[0]["workspace"] !== workspace) return [];
            // One closed without a merge has no line for it, so it gets no end.
            const open = input.open.some(
              (o) => o.workspace === workspace && o.openPrs?.includes(pr),
            );
            return [...prSpans(own, open ? to : null), ...releaseSpans(own)]
              .filter((s) => s.to > s.from)
              .map(
                (s): TimelineStep => ({
                  step: s.step,
                  pr,
                  from: new Date(s.from).toISOString(),
                  to: new Date(s.to).toISOString(),
                }),
              );
          }),
        }),
  };
}

/**
 * *workspace*'s events among *events* (already filtered to each run and sorted), as timeline rows,
 * after a `start` row at the run's first turn when that is known and comes first.
 */
function timelineOf(
  events: Record<string, unknown>[],
  workspace: string,
  firstTurn: string | undefined,
): TimelineEvent[] {
  const rows = events
    .filter((e) => e["workspace"] === workspace && TIMELINE_EVENTS.includes(String(e["event"])))
    .map((e) => ({
      at: String(e["at"]),
      event: String(e["event"]),
      ...(typeof e["stage"] === "string" ? { stage: e["stage"] } : {}),
      ...(typeof e["waited_s"] === "number" ? { waitedS: e["waited_s"] } : {}),
      ...(typeof e["exit"] === "number" ? { exit: e["exit"] } : {}),
      ...(typeof e["pr"] === "string" ? { pr: e["pr"] } : {}),
    }));
  return firstTurn && (!rows.length || ms(firstTurn) <= ms(rows[0].at))
    ? [{ at: firstTurn, event: "start" }, ...rows]
    : rows;
}

/** Every line of `<sandboxHome()>/metrics/events-*.jsonl` that parses and names its time, event and workspace. */
export function readMetricsEvents(): Record<string, unknown>[] {
  const dir = path.join(sandboxHome(), "metrics");
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^events-.*\.jsonl$/.test(f));
  } catch {
    return [];
  }
  const out: Record<string, unknown>[] = [];
  for (const f of files)
    for (const text of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
      try {
        const e = JSON.parse(text);
        // A CI coverage row has no workspace (SW-405); the trends' main-branch coverage reads it (SW-403).
        const keys = e?.event === "coverage" ? ["at", "event"] : ["at", "event", "workspace"];
        if (keys.every((k) => typeof e?.[k] === "string")) out.push(e);
      } catch {}
    }
  return out;
}

/** `usage.json` from every record branch of the local workspace repo; never fetches. */
function recordBranchUsages(): UsageRow[] {
  const repo = recordCheckout(getReposRoot(), loadWorkspaceRepo());
  if (!fs.existsSync(repo)) return [];
  const refs = spawnSync(
    "git",
    ["-C", repo, "for-each-ref", "refs/heads", "--format=%(refname:short)"],
    { encoding: "utf8" },
  );
  if (refs.status !== 0) {
    warn(`metrics: could not list record branches in ${repo}: ${refs.stderr.trim()}`);
    return [];
  }
  const branches = refs.stdout.split("\n").filter(Boolean);
  const postmortems = branchFiles(repo, branches, "postmortem.md");
  return [...(branchFiles(repo, branches, "usage.json") ?? [])].flatMap(([branch, t]) => {
    const u = usageRow(t);
    return u ? [{ ...u, postmortemProblems: postmortemProblems(postmortems?.get(branch)) }] : [];
  });
}

/** Every branch's `usage.json` with its author, as `metrics rebuild` last cached it (SW-1104). */
function cachedUsages(): UsageRow[] {
  let text = "";
  try {
    text = fs.readFileSync(usageCachePath(), "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((t) => usageRow(t) ?? []);
}

/** The oldest open ask of *root*'s live sessions. */
function oldestAsk(root: string, now: number): string | null {
  const asks = Object.values(readSessions(root, now)).flatMap((s) =>
    s.ask?.at && !sessionGone(s, now) ? [s.ask.at] : [],
  );
  return asks.sort((a, b) => ms(a) - ms(b))[0] ?? null;
}

function usageRow(text: string): UsageRow | null {
  try {
    const u = JSON.parse(text);
    return typeof u?.workspace === "string" && typeof u?.closedAt === "string" ? u : null;
  } catch {
    return null;
  }
}

/**
 * The flow metrics over *range* (default `7d`): the board of open work (working with its ICM
 * stage, ready, pr-open, awaiting release) with each card's age and current wait, each column's
 * age p50/p90, waits by cause per week (person, capacity, PR open → merge, gate retries,
 * release), cycle and lead time per ticket, and cost, tokens, active and wall time, turns and
 * gate first-pass rate. Reads the metrics event log, `usage.json` from workspace folders and from
 * the record branches already on this machine (it never fetches), and each workspace's state.
 *
 * @param opts - `range`: `"7d"`, `"30d"`, `"90d"` or `"all"`; `workspace`: a workspace name, to add its run's `timeline`; `workType`: only that work type's runs (`unknown` for untyped ones).
 * @returns The {@link MetricsReport}.
 *
 * @example
 * ```ts
 * import { metricsReport } from "werkmeister-core/sdk";
 *
 * const report = await metricsReport({ range: "30d" });
 * for (const col of report.board) console.log(col.column, col.wip, col.p90Minutes);
 * console.log(`${report.waits.person / 3600} h waiting on a person`);
 * ```
 */
export async function metricsReport(
  opts: { range?: MetricsRange; workspace?: string; workType?: string } = {},
  now = new Date(),
): Promise<MetricsReport> {
  return flowMetrics(await flowInput(now), opts.range ?? "7d", now, opts.workspace, opts.workType);
}

/** The event log, open workspaces' state, and `usage.json` from workspace folders and local record branches. */
async function flowInput(now: Date): Promise<FlowInput> {
  const rows = await Promise.all(
    (await listWorkspaces()).workspaces.map(
      async (w): Promise<{ open?: OpenWorkspace; usage?: UsageRow }> => {
        const { state, prs } = lifecycleOf(w.path);
        if (state !== "working" && state !== "ready" && state !== "pr-open" && state !== "merged") {
          const file = path.join(w.path, "usage.json");
          const usage = fs.existsSync(file) ? usageRow(fs.readFileSync(file, "utf8")) : null;
          // A closed folder still on disk types its run without a rebuild (SW-1212).
          const work_type = usage?.work_type ?? w.workType?.toLowerCase();
          const pm = path.join(w.path, "postmortem.md");
          const problems = fs.existsSync(pm)
            ? postmortemProblems(fs.readFileSync(pm, "utf8"))
            : usage?.postmortemProblems;
          return usage
            ? {
                usage: {
                  ...usage,
                  ...(work_type && { work_type }),
                  ...(problems !== undefined && { postmortemProblems: problems }),
                },
              }
            : {};
        }
        const prTimes =
          state === "ready"
            ? prs.flatMap((p) => fs.statSync(p.path, { throwIfNoEntry: false })?.mtimeMs ?? [])
            : [];
        const sessions = await getWorkspaceUsage(w.name)
          .then((u) => u.sessions)
          .catch(() => []);
        const turns = sessions.flatMap((s) => s.firstTurn ?? []).sort((a, b) => ms(a) - ms(b));
        return {
          open: {
            workspace: w.name,
            ticket: w.issueId ?? null,
            lifecycle: state,
            stage: state === "working" ? await icmStage(w.path) : null,
            firstTurn: turns[0] ?? null,
            prFileAt: prTimes.length ? new Date(Math.max(...prTimes)).toISOString() : null,
            openPrs: prs.flatMap((p) => (p.status === "open" && p.url ? [p.url] : [])),
            askAt: oldestAsk(w.path, now.getTime()),
            waitingSince: liveWaiting(w.path)?.since ?? null,
            // Lowercased as workTypeOf does for event lines: `Bugfix` is bugfix.
            workType: w.workType?.toLowerCase() ?? null,
            sessions,
          },
        };
      },
    ),
  );
  const open = rows.flatMap((r) => r.open ?? []);
  const seen = new Map<string, UsageRow>();
  // The rebuild cache first: of one snapshot's copies, only it carries `by`.
  for (const u of [
    ...cachedUsages(),
    ...rows.flatMap((r) => r.usage ?? []),
    ...recordBranchUsages(),
  ]) {
    const key = `${u.workspace}|${u.closedAt}`;
    const kept = seen.get(key);
    if (!kept) seen.set(key, u);
    // A cache from before SW-403 has no count; a later copy of the same snapshot fills it.
    else if (kept.postmortemProblems === undefined && u.postmortemProblems !== undefined)
      seen.set(key, { ...kept, postmortemProblems: u.postmortemProblems });
  }
  return { events: readMetricsEvents(), open, usages: [...seen.values()] };
}

/**
 * A `metrics-trends` bucket size.
 *
 * @example
 * ```ts
 * import { metricsTrends, type TrendBucket } from "werkmeister-core/sdk";
 *
 * const bucket: TrendBucket = "week";
 * console.log((await metricsTrends({ bucket })).rows.length);
 * ```
 */
export type TrendBucket = "day" | "week";
/** Every `TrendBucket`. */
export const TREND_BUCKETS: readonly TrendBucket[] = ["day", "week"];
/**
 * Nearest-rank percentiles and how many values they came from.
 *
 * @example
 * ```ts
 * import { type CountedPercentiles, metricsTrends } from "werkmeister-core/sdk";
 *
 * const { suites } = await metricsTrends();
 * const slowest: [string, CountedPercentiles][] = Object.entries(suites);
 * for (const [pkg, p] of slowest) console.log(pkg, p.p90Minutes, p.count);
 * ```
 */
export interface CountedPercentiles extends Percentiles {
  /** How many values. */
  count: number;
}
/**
 * One package's test minutes in a bucket.
 *
 * @example
 * ```ts
 * import { metricsTrends, type SuiteTrend } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends();
 * const tests: Record<string, SuiteTrend> = rows.at(-1)?.tests ?? {};
 * for (const [pkg, t] of Object.entries(tests)) console.log(pkg, t.p50Minutes, t.cached, t.failed);
 * ```
 */
export interface SuiteTrend extends CountedPercentiles {
  /** Runs turbo replayed from its cache, left out of the percentiles. */
  cached: number;
  /** Runs whose tests failed. */
  failed: number;
}
/**
 * One ICM stage's minutes in a bucket: percentiles over runs, and sums split by what it waited on.
 *
 * @example
 * ```ts
 * import { metricsTrends, type StageTrend } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends();
 * const stages: Record<string, StageTrend> = rows.at(-1)?.stages ?? {};
 * for (const [stage, s] of Object.entries(stages))
 *   console.log(stage, s.totalMinutes, s.personMinutes);
 * ```
 */
export interface StageTrend extends CountedPercentiles {
  /** Summed wall minutes, the previous stage's end → this stage's end. */
  totalMinutes: number;
  /** Summed minutes of `answer` waits (`waited_s` before it) inside the stage. */
  personMinutes: number;
  /** Summed minutes of `queue.admit` waits inside the stage. */
  capacityMinutes: number;
  /** Summed minutes of each run's stage with no wait of any cause (a person and a capacity wait at once count once). */
  workingMinutes: number;
  /** Summed tokens of the turns in the stage's window, over the runs whose `usage.json` has them. */
  tokens: UsageTotals;
  /** How many runs had stage tokens (snapshots closed before `SW-1100` have none). */
  tokenRuns: number;
}
/**
 * Tokens and cost of the shipped tickets closed in a bucket, each ticket's snapshots summed.
 *
 * @example
 * ```ts
 * import { metricsTrends, type TicketCost } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends();
 * const cost: TicketCost | undefined = rows.at(-1)?.perTicket;
 * if (cost) console.log(cost.tickets, cost.p50Usd, cost.p90Usd);
 * ```
 */
export interface TicketCost {
  /** Shipped tickets. */
  tickets: number;
  /** Nearest-rank p50 of each ticket's tokens (all four kinds), or null with none. */
  p50Tokens: number | null;
  /** Nearest-rank p90 of each ticket's tokens. */
  p90Tokens: number | null;
  /** p50 of each priced ticket's estimated USD, or null with none priced. */
  p50Usd: number | null;
  /** p90 of each priced ticket's estimated USD. */
  p90Usd: number | null;
  /** Tickets with any workspace lacking a cost estimate, left out of the USD percentiles. */
  unpriced: number;
}
/**
 * A shipped ticket's summed tokens and cost.
 *
 * @example
 * ```ts
 * import { type CostlyTicket, metricsTrends } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends();
 * const costliest: CostlyTicket[] = rows.flatMap((r) => r.costliest);
 * for (const t of costliest) console.log(t.ticket, t.tokens, t.estUsd);
 * ```
 */
export interface CostlyTicket {
  /** The tracker key, or the workspace name when there is none. */
  ticket: string;
  /** Its workspaces closed in the bucket. */
  workspaces: string[];
  /** Summed tokens, all four kinds. */
  tokens: number;
  /** Summed estimated USD, or null when none is priced. */
  estUsd: number | null;
}
/**
 * Tokens and cost of the abandoned snapshots closed in a bucket.
 *
 * @example
 * ```ts
 * import { type AbandonedSpend, metricsTrends } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends();
 * const spend: AbandonedSpend | undefined = rows.at(-1)?.abandonedSpend;
 * if (spend) console.log(spend.workspaces, spend.estUsd, spend.costUnknown);
 * ```
 */
export interface AbandonedSpend {
  /** Abandoned workspaces. */
  workspaces: number;
  /** Their summed tokens. */
  tokens: UsageTotals;
  /** Their summed estimated USD, or null when none is priced. */
  estUsd: number | null;
  /** Abandoned workspaces with no cost estimate. */
  costUnknown: number;
}
/**
 * A ticket whose lead time ends in a bucket.
 *
 * @example
 * ```ts
 * import { metricsTrends, type SlowTicket } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends();
 * const slowest: SlowTicket[] = rows.flatMap((r) => r.slowest);
 * for (const t of slowest) console.log(t.ticket, t.leadToReleaseMinutes ?? t.leadToMergeMinutes);
 * ```
 */
export interface SlowTicket {
  /** The tracker key, or the workspace name when there is none. */
  ticket: string;
  /** The workspace folder name. */
  workspace: string;
  /** First turn → last `pr.merged`, when that merge is in the bucket. */
  leadToMergeMinutes: number | null;
  /** First turn → last `release`, when that release is in the bucket. */
  leadToReleaseMinutes: number | null;
}
/**
 * PR heads whose CI finished in a bucket, and how many failed after the workspace's gate passed.
 *
 * @example
 * ```ts
 * import { type CiTrend, metricsTrends } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends();
 * const ci: CiTrend | undefined = rows.at(-1)?.ci;
 * if (ci) console.log(ci.failedAfterGreenGate, ci.afterGreenGate, ci.escapeRate);
 * ```
 */
export interface CiTrend {
  /** `ci.result` heads. */
  heads: number;
  /** Of them, `result: "error"`. */
  failed: number;
  /** Heads whose workspace's latest finished gate before them (exit ≠ 75) exited 0. */
  afterGreenGate: number;
  /** Of those, `result: "error"`: what the gate missed. */
  failedAfterGreenGate: number;
  /** `failedAfterGreenGate ÷ afterGreenGate`, or null with none. */
  escapeRate: number | null;
}
/**
 * Pushes after a PR opened, over the PRs merged in a bucket.
 *
 * @example
 * ```ts
 * import { metricsTrends, type ReworkTrend } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends();
 * const rework: ReworkTrend | undefined = rows.at(-1)?.rework;
 * if (rework) console.log(rework.prs, rework.p50Pushes, rework.totalPushes);
 * ```
 */
export interface ReworkTrend {
  /** Merged PRs with at least one `ci.result`. */
  prs: number;
  /** Summed pushes: each PR's distinct `ci.result` heads − 1. */
  totalPushes: number;
  /** Nearest-rank p50 of pushes per PR, or null with none. */
  p50Pushes: number | null;
  /** Nearest-rank p90 of pushes per PR. */
  p90Pushes: number | null;
}
/**
 * Post-mortem problem rows of the runs closed in a bucket.
 *
 * @example
 * ```ts
 * import { metricsTrends, type PostmortemTrend } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends();
 * const pm: PostmortemTrend | undefined = rows.at(-1)?.postmortems;
 * if (pm?.runs) console.log(pm.problems / pm.runs, pm.unknown);
 * ```
 */
export interface PostmortemTrend {
  /** Closed runs with a counted `postmortem.md`. */
  runs: number;
  /** Their summed problem rows. */
  problems: number;
  /** Runs with at least one problem. */
  withProblems: number;
  /** Closed runs with no `postmortem.md`, or one in neither shape. */
  unknown: number;
}
/**
 * One package's main-branch coverage: its latest `ci-main` `coverage` event in a bucket.
 *
 * @example
 * ```ts
 * import { type CoverageTrend, metricsTrends } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends();
 * const cov: Record<string, CoverageTrend> = rows.at(-1)?.coverage ?? {};
 * for (const [pkg, c] of Object.entries(cov)) console.log(pkg, c.lines, c.branches);
 * ```
 */
export interface CoverageTrend {
  /** Line coverage %. */
  lines: number;
  /** Branch coverage %. */
  branches: number;
  /** Function coverage %. */
  functions: number;
  /** Test count, or null when the run didn't log one. */
  tests: number | null;
}
/**
 * How many workspaces sat in each Flow column at a bucket's end. The four work columns
 * are a snapshot and include runs that started before the range; `done` and `abandoned` count only
 * runs that reached them at or after the range's start (`MetricsTrends.from`; all time for `all`).
 *
 * @example
 * ```ts
 * import { type FlowCounts, metricsTrends } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends({ range: "90d" });
 * const flow: FlowCounts | undefined = rows.at(-1)?.flow;
 * if (flow) console.log(flow.working, flow["pr-open"], flow.done);
 * ```
 */
export type FlowCounts = Record<FlowColumn | "done" | "abandoned", number>;
const zeroFlow = (): FlowCounts => ({
  working: 0,
  ready: 0,
  "pr-open": 0,
  "awaiting-release": 0,
  done: 0,
  abandoned: 0,
});
/**
 * One bucket's numbers, for every version or for one.
 *
 * @example
 * ```ts
 * import { metricsTrends, type TrendSlice } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends();
 * const byVersion: Record<string, TrendSlice> = rows.at(-1)?.byVersion ?? {};
 * for (const [version, s] of Object.entries(byVersion)) console.log(version, s.shipped, s.estUsd);
 * ```
 */
export interface TrendSlice {
  /** `usage.json` snapshots with outcome shipped, closed in the bucket. */
  shipped: number;
  /** Snapshots with outcome abandoned, closed in the bucket. */
  abandoned: number;
  /** Minutes per ICM stage (`02_spec`, …), by the bucket each stage finished in. */
  stages: Record<string, StageTrend>;
  /** Up to 5 tickets with the longest lead (to release, else to merge), longest first. */
  slowest: SlowTicket[];
  /** First turn → last `pr.merged`, by the merge's bucket. */
  leadToMerge: CountedPercentiles;
  /** First turn → last `release`, by the release's bucket. */
  leadToRelease: CountedPercentiles;
  /** Summed tokens of the snapshots closed in the bucket. */
  tokens: UsageTotals;
  /** Their summed estimated cost in USD, or null when none has one. */
  estUsd: number | null;
  /** Snapshots with no cost estimate. */
  costUnknown: number;
  /** Tokens and cost per model. */
  byModel: Record<
    string,
    {
      /** That model's summed tokens. */
      tokens: UsageTotals;
      /** Its summed estimated cost in USD, or null when no snapshot priced it. */
      estUsd: number | null;
    }
  >;
  /** Cache reads ÷ (input + cache creation + cache reads), or null with no input tokens. */
  cacheReadShare: number | null;
  /** Summed tokens of the turns after each snapshot's last finished stage. */
  unstagedTokens: UsageTotals;
  /** Per shipped ticket: tokens and cost percentiles. */
  perTicket: TicketCost;
  /** Up to 5 shipped tickets, highest cost (then tokens) first. */
  costliest: CostlyTicket[];
  /** Spend on abandoned workspaces. */
  abandonedSpend: AbandonedSpend;
  /** Summed active minutes. */
  activeMinutes: number;
  /** Summed wall-clock minutes. */
  wallClockMinutes: number;
  /** Gate runs that finished (exit ≠ 75; a 75 is a capacity retry, a `gateRetry` wait in `metrics`), by their end. */
  gate: {
    /** How many. */
    runs: number;
    /** Their summed `gate.start` → `gate.end` minutes. */
    wallMinutes: number;
    /** `passed ÷ workspaces`, or null with none. */
    firstPassRate: number | null;
    /** Workspaces whose first finished run, ending in the bucket, exited 0. */
    passed: number;
    /** Workspaces whose first finished run ended in the bucket. */
    workspaces: number;
    /** Summed `gate.row` minutes per row kind, to 0.1 min. */
    byKind: Record<GateRowKind, number>;
  };
  /** Test minutes per package: percentiles over uncached test-task runs, from `test.run` (else a `test <svc>` gate row). */
  tests: Record<string, SuiteTrend>;
  /** Workspaces per Flow column at the bucket's end (see {@link FlowCounts}). */
  flow: FlowCounts;
  /** CI results per PR head, and failures after a green gate. */
  ci: CiTrend;
  /** Pushes after the PR opened, by the merge's bucket. */
  rework: ReworkTrend;
  /** Post-mortem problem rows of the closed runs. */
  postmortems: PostmortemTrend;
  /** Main-branch coverage per package; a name two repos report is keyed `<owner>/<repo>/<package>`. */
  coverage: Record<string, CoverageTrend>;
  /** Bugs linked in the bucket to a ticket that had shipped (`SW-1348`), as `metrics rebuild` last found them. */
  escapedDefects: number;
}
/**
 * One bucket of {@link MetricsTrends}.
 *
 * @example
 * ```ts
 * import { metricsTrends, type TrendRow } from "werkmeister-core/sdk";
 *
 * const rows: TrendRow[] = (await metricsTrends({ bucket: "day" })).rows;
 * for (const r of rows) console.log(r.bucket, r.shipped, r.abandoned);
 * ```
 */
export interface TrendRow extends TrendSlice {
  /** `week`: its Monday (UTC); `day`: the UTC date; `YYYY-MM-DD`. */
  bucket: string;
  /** The same numbers per `usage.json` `werkmeister.version` of each item's workspace, `"unknown"` with none. */
  byVersion: Record<string, TrendSlice>;
}
/**
 * What {@link metricsTrends} returns.
 *
 * @example
 * ```ts
 * import { type MetricsTrends, metricsTrends } from "werkmeister-core/sdk";
 *
 * const trends: MetricsTrends = await metricsTrends({ bucket: "day" });
 * console.log(trends.rows.map((r) => [r.bucket, Object.keys(r.byVersion)]));
 * ```
 */
export interface MetricsTrends {
  /** The range asked for. */
  range: MetricsRange;
  /** The bucket size asked for. */
  bucket: TrendBucket;
  /** The range's start rounded down to its bucket's start (Monday or midnight, UTC), or null for `all`. */
  from: string | null;
  /** The range's end: now. */
  to: string;
  /** One row per bucket from the range's start (for `all`, the oldest item) to now, oldest first, no gaps. */
  rows: TrendRow[];
  /** Test minutes per package over the whole range, every version: ranks the slowest suites. */
  suites: Record<string, CountedPercentiles>;
  /** {@link MetricsTrends.suites} per werkmeister version. */
  suitesByVersion: Record<string, Record<string, CountedPercentiles>>;
}

type TrendItem = { at: string; version: string } & (
  | { kind: "closed"; usage: UsageRow }
  | {
      kind: "stage";
      stage: string;
      minutes: number;
      person: number;
      capacity: number;
      working: number;
      tokens: UsageTotals | null;
    }
  | {
      kind: "leadToMerge" | "leadToRelease";
      minutes: number;
      workspace: string;
      ticket: string;
    }
  | { kind: "gate"; minutes: number }
  | { kind: "gateRow"; rowKind: GateRowKind; minutes: number }
  | { kind: "testRun"; package: string; minutes: number; cached: boolean; failed: boolean }
  | { kind: "firstGate"; passed: boolean }
  | { kind: "ciResult"; greenGate: boolean; failed: boolean }
  | { kind: "prPushes"; pushes: number }
  | { kind: "escapedDefect" }
  /** *key*: the package name, or `<repo>/<package>` when two repos report that name (SW-1470). */
  | ({ kind: "coverage"; key: string } & CoverageTrend)
);

const zeroTokens = (): UsageTotals => ({ input: 0, output: 0, cacheCreation: 0, cacheRead: 0 });
const addTokens = (a: UsageTotals, b: UsageTotals | undefined) => {
  for (const k of Object.keys(a) as (keyof UsageTotals)[]) a[k] += b?.[k] ?? 0;
};
const counted = (values: number[]): CountedPercentiles => ({
  ...percentiles(values),
  count: values.length,
});

const slowLead = (t: SlowTicket) => t.leadToReleaseMinutes ?? t.leadToMergeMinutes ?? 0;
const sortSlowest = (ts: SlowTicket[]) => ts.sort((a, b) => slowLead(b) - slowLead(a)).slice(0, 5);
// Optional: a hand-written or older usage.json can lack totals, as addTokens allows.
const tokenSum = (t: UsageTotals | undefined) =>
  t ? t.input + t.output + t.cacheCreation + t.cacheRead : 0;

/** *rows*' shipped snapshots summed per ticket (workspace name when none). */
function shippedTickets(rows: UsageRow[]): { tickets: CostlyTicket[]; partial: Set<string> } {
  const byTicket = new Map<string, CostlyTicket>();
  // A ticket with any unpriced workspace counts as unpriced, so a partial cost never reads as the whole (SW-1100 Q3).
  const partial = new Set<string>();
  for (const u of rows) {
    if (u.outcome !== "shipped") continue;
    const key = u.ticket ?? u.workspace;
    const t = byTicket.get(key) ?? { ticket: key, workspaces: [], tokens: 0, estUsd: null };
    t.workspaces.push(u.workspace);
    t.tokens += tokenSum(u.totals);
    if (u.estUsd != null) t.estUsd = (t.estUsd ?? 0) + u.estUsd;
    else partial.add(key);
    byTicket.set(key, t);
  }
  return { tickets: [...byTicket.values()], partial };
}

function ticketCost({ tickets, partial }: ReturnType<typeof shippedTickets>): TicketCost {
  const tokens = tickets.map((t) => t.tokens);
  const usd = tickets.flatMap((t) => (t.estUsd == null || partial.has(t.ticket) ? [] : [t.estUsd]));
  return {
    tickets: tickets.length,
    p50Tokens: percentile(tokens, 0.5),
    p90Tokens: percentile(tokens, 0.9),
    p50Usd: percentile(usd, 0.5),
    p90Usd: percentile(usd, 0.9),
    unpriced: tickets.length - usd.length,
  };
}

const sortCostliest = (ts: CostlyTicket[]) =>
  [...ts].sort((a, b) => (b.estUsd ?? 0) - (a.estUsd ?? 0) || b.tokens - a.tokens).slice(0, 5);

function stageTokenSum(runs: Extract<TrendItem, { kind: "stage" }>[]) {
  const tokens = zeroTokens();
  let tokenRuns = 0;
  for (const r of runs)
    if (r.tokens) {
      addTokens(tokens, r.tokens);
      tokenRuns++;
    }
  return { tokens, tokenRuns };
}

function trendSlice(items: TrendItem[], flow: FlowCounts): TrendSlice {
  const closed = items.flatMap((i) => (i.kind === "closed" ? [i.usage] : []));
  const minutesOf = (kind: TrendItem["kind"]) =>
    items.flatMap((i) => (i.kind === kind && "minutes" in i ? [i.minutes] : []));
  const stageRuns = new Map<string, Extract<TrendItem, { kind: "stage" }>[]>();
  for (const i of items)
    if (i.kind === "stage") stageRuns.set(i.stage, [...(stageRuns.get(i.stage) ?? []), i]);
  const sumOf = (ns: number[]) => Math.round(ns.reduce((a, n) => a + n, 0));
  const slow = new Map<string, SlowTicket>();
  for (const i of items) {
    if (i.kind !== "leadToMerge" && i.kind !== "leadToRelease") continue;
    const t = slow.get(i.workspace) ?? {
      ticket: i.ticket,
      workspace: i.workspace,
      leadToMergeMinutes: null,
      leadToReleaseMinutes: null,
    };
    t[i.kind === "leadToMerge" ? "leadToMergeMinutes" : "leadToReleaseMinutes"] = i.minutes;
    slow.set(i.workspace, t);
  }
  // The same cost math as the report's usage (SW-1128), so the two can't drift apart.
  const { tokens, estUsd, costUnknown, cacheReadShare, activeMinutes, wallClockMinutes } =
    usageRollup(closed);
  const firstGates = items.flatMap((i) => (i.kind === "firstGate" ? [i.passed] : []));
  const passed = firstGates.filter(Boolean).length;
  const gateMinutes = minutesOf("gate");
  const tickets = shippedTickets(closed);
  const abandoned = usageRollup(closed.filter((u) => u.outcome === "abandoned"));
  const unstagedTokens = zeroTokens();
  for (const u of closed) addTokens(unstagedTokens, u.unstagedTokens);
  return {
    shipped: closed.filter((u) => u.outcome === "shipped").length,
    abandoned: closed.filter((u) => u.outcome === "abandoned").length,
    stages: Object.fromEntries(
      [...stageRuns].map(([s, runs]) => [
        s,
        {
          ...counted(runs.map((r) => r.minutes)),
          totalMinutes: sumOf(runs.map((r) => r.minutes)),
          personMinutes: sumOf(runs.map((r) => r.person)),
          capacityMinutes: sumOf(runs.map((r) => r.capacity)),
          workingMinutes: sumOf(runs.map((r) => r.working)),
          ...stageTokenSum(runs),
        },
      ]),
    ),
    slowest: sortSlowest([...slow.values()]),
    leadToMerge: counted(minutesOf("leadToMerge")),
    leadToRelease: counted(minutesOf("leadToRelease")),
    tokens,
    estUsd,
    costUnknown,
    byModel: modelRollup(closed),
    cacheReadShare,
    unstagedTokens,
    perTicket: ticketCost(tickets),
    costliest: sortCostliest(tickets.tickets),
    abandonedSpend: {
      workspaces: abandoned.workspaces,
      tokens: abandoned.tokens,
      estUsd: abandoned.estUsd,
      costUnknown: abandoned.costUnknown,
    },
    activeMinutes,
    wallClockMinutes,
    gate: {
      runs: gateMinutes.length,
      wallMinutes: Math.round(gateMinutes.reduce((a, m) => a + m, 0)),
      firstPassRate: firstGates.length ? passed / firstGates.length : null,
      passed,
      workspaces: firstGates.length,
      byKind: Object.fromEntries(
        GATE_ROW_KINDS.map((k) => [
          k,
          Math.round(
            items.reduce(
              (a, i) => a + (i.kind === "gateRow" && i.rowKind === k ? i.minutes : 0),
              0,
            ) * 10,
          ) / 10,
        ]),
      ) as Record<GateRowKind, number>,
    },
    tests: Object.fromEntries(
      [...testRuns(items)].map(([pkg, runs]) => [
        pkg,
        {
          ...counted(runs.filter((r) => !r.cached).map((r) => r.minutes)),
          cached: runs.filter((r) => r.cached).length,
          failed: runs.filter((r) => r.failed).length,
        },
      ]),
    ),
    flow,
    ci: ciTrend(items),
    rework: reworkTrend(items),
    postmortems: {
      runs: closed.filter((u) => typeof u.postmortemProblems === "number").length,
      problems: closed.reduce((a, u) => a + (u.postmortemProblems ?? 0), 0),
      withProblems: closed.filter((u) => (u.postmortemProblems ?? 0) > 0).length,
      unknown: closed.filter((u) => typeof u.postmortemProblems !== "number").length,
    },
    coverage: latestCoverage(items),
    escapedDefects: items.filter((i) => i.kind === "escapedDefect").length,
  };
}

function ciTrend(items: TrendItem[]): CiTrend {
  const heads = items.flatMap((i) => (i.kind === "ciResult" ? [i] : []));
  const green = heads.filter((h) => h.greenGate);
  const missed = green.filter((h) => h.failed).length;
  return {
    heads: heads.length,
    failed: heads.filter((h) => h.failed).length,
    afterGreenGate: green.length,
    failedAfterGreenGate: missed,
    escapeRate: green.length ? missed / green.length : null,
  };
}

function reworkTrend(items: TrendItem[]): ReworkTrend {
  const pushes = items.flatMap((i) => (i.kind === "prPushes" ? [i.pushes] : []));
  return {
    prs: pushes.length,
    totalPushes: pushes.reduce((a, n) => a + n, 0),
    p50Pushes: percentile(pushes, 0.5),
    p90Pushes: percentile(pushes, 0.9),
  };
}

/** Each package's latest coverage item of *items*, by its repo-qualified key. */
function latestCoverage(items: TrendItem[]): Record<string, CoverageTrend> {
  const latest = new Map<string, Extract<TrendItem, { kind: "coverage" }>>();
  for (const i of items)
    if (i.kind === "coverage") {
      const seen = latest.get(i.key);
      if (!seen || ms(i.at) >= ms(seen.at)) latest.set(i.key, i);
    }
  return Object.fromEntries(
    [...latest].map(([pkg, c]) => [
      pkg,
      { lines: c.lines, branches: c.branches, functions: c.functions, tests: c.tests },
    ]),
  );
}

const GATE_ROW_KINDS: readonly GateRowKind[] = ["setup", "lint", "test", "release", "checks"];

function testRuns(items: TrendItem[]): Map<string, Extract<TrendItem, { kind: "testRun" }>[]> {
  const out = new Map<string, Extract<TrendItem, { kind: "testRun" }>[]>();
  for (const i of items)
    if (i.kind === "testRun") out.set(i.package, [...(out.get(i.package) ?? []), i]);
  return out;
}

/** Uncached test minutes per package. */
const suitePercentiles = (items: TrendItem[]) =>
  Object.fromEntries(
    [...testRuns(items)].map(([pkg, runs]) => [
      pkg,
      counted(runs.filter((r) => !r.cached).map((r) => r.minutes)),
    ]),
  );

/**
 * *input* as one row per *bucket* over *range*, as of *now*, each split by werkmeister version.
 * Pure. Every item lands in the bucket of the time it ended (SW-1097 Q3).
 */
export function trendSeries(
  all: FlowInput,
  range: MetricsRange,
  bucket: TrendBucket,
  now: Date,
  /** Only this work type's runs (SW-1212). */
  workType?: string,
): MetricsTrends {
  const input = workType ? sliceInput(all, workTypes(all), workType) : all;
  const to = now.getTime();
  const bucketOf = (t: number) =>
    bucket === "week" ? weekOf(t) : new Date(t).toISOString().slice(0, 10);
  // Snapped to its bucket's start, so the first row holds its whole week or day (SW-1112).
  const from = range === "all" ? null : ms(bucketOf(to - Number.parseInt(range, 10) * DAY_MS));
  const inRange = (t: string | undefined | null): t is string =>
    !!t && !Number.isNaN(ms(t)) && ms(t) <= to && (from === null || ms(t) >= from);

  // The newest snapshot of a workspace names its version (SW-1097 Q4).
  const version = new Map<string, { closedAt: string; v: string }>();
  for (const u of input.usages) {
    const seen = version.get(u.workspace);
    if (!seen || ms(u.closedAt) > ms(seen.closedAt))
      version.set(u.workspace, { closedAt: u.closedAt, v: u.werkmeister?.version ?? "unknown" });
  }
  const versionOf = (ws: string) => version.get(ws)?.v ?? "unknown";

  const { firstTurn, events } = runEvents(input);
  // `any` is every wait whatever its cause: a person and a capacity wait at once is one wait to working.
  type WaitCauseOrAny = "person" | "capacity" | "any";
  const waits = new Map<string, { cause: WaitCauseOrAny; from: number; to: number }[]>();
  for (const e of events) {
    const cause =
      e["event"] === "answer" ? "person" : e["event"] === "queue.admit" ? "capacity" : null;
    const s = Number(e["waited_s"]) || 0;
    if (!cause || s <= 0) continue;
    const ws = String(e["workspace"]);
    const at = ms(String(e["at"]));
    const list = waits.get(ws) ?? [];
    list.push(
      { cause, from: at - s * 1000, to: at },
      { cause: "any", from: at - s * 1000, to: at },
    );
    waits.set(ws, list);
  }
  // Parallel sessions can wait at once: merge each cause's overlapping windows so none counts twice.
  for (const [ws, list] of waits) {
    const merged: typeof list = [];
    for (const w of [...list].sort((a, b) => a.cause.localeCompare(b.cause) || a.from - b.from)) {
      const last = merged.at(-1);
      if (last?.cause === w.cause && w.from <= last.to) last.to = Math.max(last.to, w.to);
      else merged.push({ ...w });
    }
    waits.set(ws, merged);
  }

  const items: TrendItem[] = [];
  const ticketOf = new Map<string, string>();
  for (const o of input.open) if (o.ticket) ticketOf.set(o.workspace, o.ticket);
  for (const u of input.usages) {
    const v = versionOf(u.workspace);
    if (u.ticket) ticketOf.set(u.workspace, u.ticket);
    items.push({ at: u.closedAt, version: v, kind: "closed", usage: u });
    for (const s of u.stages ?? []) {
      if (!s.finishedAt || s.minutes == null) continue;
      // `minutes` is the previous stage's end → this one's (usage_snapshot), so this is its window.
      const end = ms(s.finishedAt);
      const start = end - s.minutes * 60_000;
      const waited: Record<WaitCauseOrAny, number> = { person: 0, capacity: 0, any: 0 };
      for (const w of waits.get(u.workspace) ?? [])
        waited[w.cause] += Math.max(0, Math.min(end, w.to) - Math.max(start, w.from)) / 60_000;
      items.push({
        at: s.finishedAt,
        version: v,
        kind: "stage",
        stage: s.stage,
        minutes: s.minutes,
        person: waited.person,
        capacity: waited.capacity,
        working: Math.max(0, s.minutes - waited.any),
        tokens: s.tokens ?? null,
      });
    }
  }
  const lastMerged = new Map<string, string>();
  const lastRelease = new Map<string, string>();
  // flowCore's other two column edges (SW-1107); events are oldest first, so the first set wins.
  const firstGate = new Map<string, string>();
  const firstOpen = new Map<string, string>();
  const gateStart = new Map<string, string>();
  const firstFinished = new Set<string>();
  // A capacity retry's rows are left out, as its wall minutes are.
  const retried = new Set(
    events
      .filter((e) => e["event"] === "gate.end" && Number(e["exit"]) === 75)
      .map((e) => String(e["run"])),
  );
  const rowsWithTasks = new Set(
    events
      .filter((e) => e["event"] === "test.run" && String(e["task"]).startsWith("test"))
      .map((e) => `${e["run"]}\0${e["row"]}`),
  );
  for (const e of events) {
    const at = String(e["at"]);
    const ws = String(e["workspace"]);
    if (e["event"] === "gate.start" && !firstGate.has(ws)) firstGate.set(ws, at);
    if (e["event"] === "pr.open" && !firstOpen.has(ws)) firstOpen.set(ws, at);
    if (e["event"] === "pr.merged") lastMerged.set(ws, max(lastMerged.get(ws), at));
    else if (e["event"] === "release") lastRelease.set(ws, max(lastRelease.get(ws), at));
    else if (e["event"] === "gate.row" && !retried.has(String(e["run"]))) {
      const row = String(e["row"]);
      const rowKind = (e["row_kind"] as GateRowKind | undefined) ?? gateRowKind(row);
      const minutes = Number(e["duration_ms"]) / 60_000;
      items.push({ at, version: versionOf(ws), kind: "gateRow", rowKind, minutes });
      // shortcut: a skipped or covered row is the only sub-second test row; key on a skip flag if gate.row ever gets one.
      if (
        rowKind === "test" &&
        row.startsWith("test ") &&
        Number(e["duration_ms"]) >= 1000 &&
        !rowsWithTasks.has(`${e["run"]}\0${row}`)
      )
        items.push({
          at,
          version: versionOf(ws),
          kind: "testRun",
          package: row.slice("test ".length),
          minutes,
          cached: false,
          failed: e["result"] === "error",
        });
    } else if (
      e["event"] === "test.run" &&
      String(e["task"]).startsWith("test") &&
      !retried.has(String(e["run"]))
    )
      items.push({
        at,
        version: versionOf(ws),
        kind: "testRun",
        package: String(e["package"]),
        minutes: Number(e["duration_ms"]) / 60_000,
        cached: e["cached"] === true,
        failed: e["result"] === "error",
      });
    else if (e["event"] === "gate.start") gateStart.set(String(e["run"]), at);
    else if (e["event"] === "gate.end" && Number(e["exit"]) !== 75) {
      const start = gateStart.get(String(e["run"]));
      if (start)
        items.push({
          at,
          version: versionOf(ws),
          kind: "gate",
          minutes: (ms(at) - ms(start)) / 60_000,
        });
      if (!firstFinished.has(ws)) {
        firstFinished.add(ws);
        items.push({
          at,
          version: versionOf(ws),
          kind: "firstGate",
          passed: Number(e["exit"]) === 0,
        });
      }
    }
  }
  // SW-403: each CI verdict against the workspace's latest finished gate before it, and pushes per merged PR.
  const lastGateExit = new Map<string, number>();
  const prHeads = new Map<string, { ws: string; commits: Set<string> }>();
  const prMerged = new Map<string, string>();
  // The writer checks the log, then appends, unlocked: a race or a next-month re-run doubles a head.
  const seenHead = new Set<string>();
  for (const e of events) {
    const ws = String(e["workspace"]);
    const at = String(e["at"]);
    if (e["event"] === "gate.end" && Number(e["exit"]) !== 75)
      lastGateExit.set(ws, Number(e["exit"]));
    else if (e["event"] === "pr.merged") prMerged.set(String(e["pr"]), at);
    else if (e["event"] === "ci.result") {
      const head = `${e["pr"]}|${e["commit"]}`;
      if (seenHead.has(head)) continue;
      seenHead.add(head);
      items.push({
        at,
        version: versionOf(ws),
        kind: "ciResult",
        greenGate: lastGateExit.get(ws) === 0,
        failed: e["result"] === "error",
      });
      const pr = String(e["pr"]);
      const heads = prHeads.get(pr) ?? { ws, commits: new Set<string>() };
      heads.commits.add(String(e["commit"]));
      prHeads.set(pr, heads);
    }
  }
  // shortcut: counts heads whose CI finished, not raw pushes; log a pr.push event if that undercounts.
  for (const [pr, at] of prMerged) {
    const heads = prHeads.get(pr);
    if (heads)
      items.push({
        at,
        version: versionOf(heads.ws),
        kind: "prPushes",
        pushes: Math.max(0, heads.commits.size - 1),
      });
  }
  // SW-1348: once per bug, though two machines' rebuilds can each have logged it.
  const bugs = new Set<unknown>();
  for (const e of events)
    if (e["event"] === "defect.escaped" && !bugs.has(e["bug"])) {
      bugs.add(e["bug"]);
      const version = versionOf(String(e["workspace"]));
      items.push({ at: String(e["at"]), version, kind: "escapedDefect" });
    }
  // Main-branch coverage is the repo's, not a run's: read past the work-type filter.
  const mainCoverage = all.events.filter(
    (e) => e["event"] === "coverage" && e["source"] === "ci-main",
  );
  // shortcut: a commit's werkmeister version is its `werkmeister` package row's; other repos read "unknown".
  const commitVersion = new Map<string, string>();
  for (const e of mainCoverage)
    if (e["package"] === "werkmeister" && typeof e["version"] === "string")
      commitVersion.set(String(e["commit"]), e["version"].split("+")[0]);
  // A name two repos report gets its repo in front, over all rows so a package keeps one key in every bucket;
  // a row logged before rows named their repo keeps the bare name (SW-1470).
  const reposOf = new Map<string, Set<string>>();
  for (const e of mainCoverage)
    if (typeof e["repo"] === "string")
      reposOf.set(
        String(e["package"]),
        (reposOf.get(String(e["package"])) ?? new Set()).add(e["repo"]),
      );
  for (const e of mainCoverage)
    items.push({
      at: String(e["at"]),
      version: commitVersion.get(String(e["commit"])) ?? "unknown",
      kind: "coverage",
      key:
        typeof e["repo"] === "string" && (reposOf.get(String(e["package"]))?.size ?? 0) > 1
          ? `${e["repo"]}/${e["package"]}`
          : String(e["package"]),
      lines: Number(e["lines"]),
      branches: Number(e["branches"]),
      functions: Number(e["functions"]),
      tests: typeof e["tests"] === "number" ? e["tests"] : null,
    });
  for (const [kind, last] of [
    ["leadToMerge", lastMerged],
    ["leadToRelease", lastRelease],
  ] as const)
    for (const [ws, at] of last) {
      const start = firstTurn.get(ws);
      if (start)
        items.push({
          at,
          version: versionOf(ws),
          kind,
          minutes: minutes(start, at),
          workspace: ws,
          ticket: ticketOf.get(ws) ?? ws,
        });
    }

  // SW-1107: each run's Flow column edges. A closed run is done (or abandoned) by its close-out at
  // the latest; a merge with no release is done unless the workspace still waits for its tag.
  type Run = Partial<Record<keyof FlowCounts, string>> & { version: string };
  const lifecycle = new Map(input.open.map((o) => [o.workspace, o.lifecycle]));
  const newest = new Map<string, UsageRow>();
  for (const u of input.usages) {
    const seen = newest.get(u.workspace);
    if (!seen || ms(u.closedAt) > ms(seen.closedAt)) newest.set(u.workspace, u);
  }
  const runs: Run[] = [];
  for (const ws of new Set([
    ...firstTurn.keys(),
    ...firstGate.keys(),
    ...firstOpen.keys(),
    ...lastMerged.keys(),
    ...lastRelease.keys(),
    ...newest.keys(),
  ])) {
    // An open workspace is a new run of its name: its snapshots are earlier runs, counted below.
    const snap = lifecycle.has(ws) ? undefined : newest.get(ws);
    const merged = lastMerged.get(ws);
    // shortcut: a tag-repo run closed out before its release was logged reads as done at its merge; log a release-pending marker if that bites.
    let done =
      lastRelease.get(ws) ??
      (merged && lifecycle.get(ws) !== "merged" ? merged : undefined) ??
      (snap && snap.outcome !== "abandoned" ? snap.closedAt : undefined);
    if (done && snap && ms(snap.closedAt) < ms(done)) done = snap.closedAt;
    // Neither open, closed on record nor done (a closed folder with no usage.json, a record branch
    // not on this machine): its end is unknown, so it never counts as work in progress.
    if (!lifecycle.has(ws) && !snap && !done) continue;
    runs.push({
      version: versionOf(ws),
      working: firstTurn.get(ws),
      ready: firstGate.get(ws),
      "pr-open": firstOpen.get(ws),
      "awaiting-release": merged,
      done,
      abandoned: snap?.outcome === "abandoned" ? snap.closedAt : undefined,
    });
  }
  // shortcut: an earlier run of a reused name counts only at its close-out; its events were filtered out by runEvents.
  for (const u of input.usages)
    if (u !== newest.get(u.workspace) || lifecycle.has(u.workspace))
      runs.push({
        version: u.werkmeister?.version ?? "unknown",
        [u.outcome === "abandoned" ? "abandoned" : "done"]: u.closedAt,
      });
  // Top to bottom: the first column a run has reached by *end* (exclusive) is where it sits.
  const LATEST_FIRST: (keyof FlowCounts)[] = [
    "abandoned",
    "done",
    "awaiting-release",
    "pr-open",
    "ready",
    "working",
  ];
  const flowAt = (rs: Run[], end: number): FlowCounts => {
    const flow = zeroFlow();
    for (const r of rs)
      for (const col of LATEST_FIRST) {
        const t = r[col];
        if (t === undefined || Number.isNaN(ms(t)) || ms(t) >= end) continue;
        // Done and abandoned are cumulative from the range's start (SW-1107 Q4); the rest are WIP.
        if ((col !== "done" && col !== "abandoned") || from === null || ms(t) >= from) flow[col]++;
        break;
      }
    return flow;
  };
  const runsByVersion = groupBy(runs, (r) => r.version);

  const kept = items.filter((i) => inRange(i.at));
  const byBucket = new Map<string, TrendItem[]>();
  // For `all`, rows also start at the oldest column edge, so work on the board with nothing
  // finished yet still has rows to draw.
  const starts = [
    ...kept.map((i) => ms(i.at)),
    ...runs.flatMap((r) =>
      LATEST_FIRST.flatMap((c) => {
        const t = r[c];
        return inRange(t) ? [ms(t)] : [];
      }),
    ),
  ];
  const first = from ?? (starts.length ? Math.min(...starts) : null);
  if (first !== null)
    for (let d = ms(bucketOf(first)); d <= to; d += (bucket === "week" ? 7 : 1) * DAY_MS)
      byBucket.set(bucketOf(d), []);
  for (const i of kept) byBucket.get(bucketOf(ms(i.at)))?.push(i);

  return {
    range,
    bucket,
    from: from === null ? null : new Date(from).toISOString(),
    to: now.toISOString(),
    suites: suitePercentiles(kept),
    suitesByVersion: Object.fromEntries(
      [...new Set(kept.map((i) => i.version))].map((v) => [
        v,
        suitePercentiles(kept.filter((i) => i.version === v)),
      ]),
    ),
    rows: [...byBucket].map(([b, its], k, buckets) => {
      // The instant the next bucket starts, or just after now for the last one.
      const end = k + 1 < buckets.length ? ms(buckets[k + 1][0]) : to + 1;
      const versions = new Map<string, TrendItem[]>();
      for (const i of its) versions.set(i.version, [...(versions.get(i.version) ?? []), i]);
      const flows = new Map<string, FlowCounts>();
      for (const [v, rs] of runsByVersion) {
        const f = flowAt(rs, end);
        if (!Object.values(f).some((n) => n > 0)) continue;
        flows.set(v, f);
        // A version with work on the board but nothing finished in the bucket still gets its entry.
        if (!versions.has(v)) versions.set(v, []);
      }
      return {
        bucket: b,
        ...trendSlice(its, flowAt(runs, end)),
        byVersion: Object.fromEntries(
          [...versions].map(([v, vi]) => [v, trendSlice(vi, flows.get(v) ?? zeroFlow())]),
        ),
      };
    }),
  };
}

/**
 * Daily or weekly series over *range* (default `30d`, bucket `week`): shipped and abandoned
 * workspaces, ICM stage minutes p50/p90, lead time from the first turn to merge and to release,
 * tokens and cost by model, cache-read share, tokens per ICM stage and after the last stage, tokens
 * and cost per shipped ticket (p50, p90) with the five costliest, abandoned spend, active and wall minutes, gate runs, minutes (also by
 * row kind) and first-pass rate, test minutes per package, workspaces per Flow column at each
 * bucket's end ({@link FlowCounts}), CI failures after a green gate, pushes after a PR opened,
 * post-mortem problem rows and main-branch coverage per package, each row also split by werkmeister
 * version; `suites` holds the per-package test minutes over the whole range. Reads what {@link metricsReport}
 * reads; never fetches.
 *
 * @param opts - `range`: `"7d"`, `"30d"`, `"90d"` or `"all"`; `bucket`: `"day"` or `"week"`; `workType`: only that work type's runs.
 * @returns The {@link MetricsTrends}.
 *
 * @example
 * ```ts
 * import { metricsTrends } from "werkmeister-core/sdk";
 *
 * const { rows } = await metricsTrends({ range: "90d" });
 * for (const r of rows) console.log(r.bucket, r.stages["03_implement"]?.p90Minutes, r.estUsd);
 * ```
 */
export async function metricsTrends(
  opts: { range?: MetricsRange; bucket?: TrendBucket; workType?: string } = {},
  now = new Date(),
): Promise<MetricsTrends> {
  const { range = "30d", bucket = "week", workType } = opts;
  return trendSeries(await flowInput(now), range, bucket, now, workType);
}
