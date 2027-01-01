/**
 * Workspace PR lifecycle (docs/workspace-lifecycle.md): per-repo PR files, the
 * pre-PR gate, `werkmeister pr open|status`, the lifecycle state the pane shows,
 * and close-out. The PR files are the only state; GitHub and release tags are
 * read on demand and written back into them.
 */

import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";

import {
  clearNotice,
  raiseNotice,
  readLastStop,
  writeLastStop,
  writeNudge,
  writeWakeNudge,
} from "./agent_state.js";
import {
  changedStartFields,
  hostAccess,
  serviceNoTests,
  serviceTestCommand,
  withComposeMounts,
} from "./archetypes.js";
import { ciNeverStarted, startCiCommands } from "./ci_start.js";
import { COMPOSE_FILE } from "./compose_file.js";
import {
  type ArchetypeRegistry,
  containerOf,
  dotDir,
  envVar,
  getReposRoot,
  healthEndpointOf,
  IDLE_SERVICE_TYPES,
  isFixture,
  loadArchetypes,
  loadReposConfig,
  loadServices,
  type RepoEntry,
  type ReposConfig,
  type ServicesConfig,
  sandboxHome,
  servicesYamlPath,
} from "./config.js";
import { writeContextSnapshot } from "./context_snapshot.js";
import { recordGateCoverage, writeCoverageSnapshot } from "./coverage.js";
import { daemonStatus } from "./daemon_client.js";
import { dockerDropLine } from "./docker.js";
import { logsDir } from "./dot_dir.js";
import { readEnvFile } from "./env_file.js";
import { reserveRow, rowMemory, waitForRowMemory } from "./gate_rows.js";
import { GATE_COMPOSE_FILE, renderGateCompose } from "./generate.js";
import { appInstallationToken, refuseAppToken } from "./github_app.js";
import { standardsDirPath } from "./global_config.js";
import { updateNoteStatus } from "./graduate.js";
import { elapsedText, startHeartbeat } from "./heartbeat.js";
import { eachIssue, type IssueStatuses, issueStatuses, moveIssue } from "./issue_status.js";
import {
  groupOf,
  issueIdOf,
  issueRefsOf,
  issueTracker,
  ProjectError,
  projectOf,
} from "./issue_tracker.js";
import type { IssueTrackerStrategy } from "./issue_trackers/types.js";
import { checkForwardHealth } from "./k8s.js";
import {
  DETACHED_CAPACITY_WAIT_MS,
  GATE_CAPACITY_WAIT_MS,
  gateRunningMarker,
  grantWaiters,
  idleStopMinutes,
  lastExecMarker,
  liveSessions,
  readServicesFromWorkspace,
  runningFeatures,
  startService,
  stop as stopFeature,
  stopIdle,
} from "./lifecycle.js";
import { currentLogger } from "./logger.js";
import {
  originSlug,
  type PrWatchScheduleState,
  prWatchScheduleState,
  type Step,
} from "./machine_setup.js";
import { queuePositions } from "./merge_queue.js";
import {
  gateRowKind,
  metricsPath,
  recordEvent,
  runTag,
  timed,
  workspaceSlice,
  writeLogRecord,
} from "./metrics.js";
import { openDecisions } from "./notes.js";
import { prRulesPath } from "./pr_guard.js";
import { OWN_FOOTER, readyAgain, releaseHold } from "./pr_hold.js";
import {
  abandonWorkspace,
  branchTakenBy,
  commitsAhead,
  execRun,
  isCommitName,
  isOwnBranch,
  type Lifecycle,
  lifecycleOf,
  listPrFiles,
  originBase,
  ownBranch,
  ownWorktree,
  PAST_MERGE,
  type PrFile,
  parsePrFile,
  prFileDir,
  type Run,
  readPrFiles,
  reason,
  removalBlockers,
  renderCloseout,
  reviewAsks,
  SETTLED,
  statusOf,
  strayFile,
  strayWorkspace,
  writePrFields,
} from "./pr_state.js";
import { prTimeline, releaseQueuedAt } from "./pr_timeline.js";
import {
  branchRegistry,
  FRAGMENT_REL,
  type MergedRegistry,
  registryChanges,
  syncRegistry,
} from "./registry_sync.js";
import { info, warn } from "./reporter.js";
import { loadNote } from "./resources.js";
import {
  commitAndPushRecord,
  listRepoWorktrees,
  listWorkspaces,
  removeWorkspace,
  resolveSessionSource,
  resolveWorkspaceDir,
  sendToClaudeSession,
  sessionStartDir,
  WorkspaceError,
  worktreeSources,
} from "./sandbox.js";
import {
  hostLoadLimit,
  loadReading,
  lowMemory,
  macLoadOver,
  portHolders,
  readHostLoad,
  readHostMemory,
  readVmLoad,
  serviceStarts,
  waitForHostLoadNow,
  waitForMacLoad,
} from "./scheduler_state.js";
import { getServicePort } from "./slots.js";
import { repoDirs } from "./standards.js";
import { standardsEditBlocker } from "./standards_pr.js";
import { STDIN_GUARD, TEMP_HOME_SCRIPT } from "./temp_home.js";
import { readTurboTasks, recordTestRuns } from "./test_runs.js";
import { childEnv, shellQuote, stripAnsi, toolBin } from "./tool_bins.js";
import { writeUsageSnapshot } from "./usage_snapshot.js";
import { versionOnly } from "./version_bump.js";
import { repoDir, repoRel } from "./workspace_layout.js";
import { loadConfigFile, readAutonomous } from "./workspace_prompts.js";

export {
  abandonWorkspace,
  commitsAhead,
  isPrFileText,
  type Lifecycle,
  lifecycleOf,
  originBase,
  type PrFile,
  parsePrFile,
  prFileDir,
  type Run,
  readPrFiles,
  removalBlockers,
  renderCloseout,
  writePrFields,
} from "./pr_state.js";

export type PrStatus =
  | "draft"
  | "approved"
  | "open"
  | "merged"
  | "shipped"
  | "closed"
  | "abandoned";
/**
 * Everything the PR lifecycle does outside the process: commands, the registry,
 * the tracker, commits and pushes, container stops. {@link gatePrs},
 * {@link openPrs}, {@link adoptPr}, {@link newPr} and {@link checkInTriage}
 * take it last and default to {@link defaultDeps}; pass your own to stub a seam,
 * for example in a test.
 *
 * @example
 * ```ts
 * import { type Deps, defaultDeps, gatePrs } from "werkmeister-core/sdk";
 *
 * const real = defaultDeps();
 * const deps: Deps = {
 *   ...real,
 *   run: async (bin, args, cwd) => {
 *     console.log(`$ ${bin} ${args.join(" ")}`);
 *     return real.run(bin, args, cwd);
 *   },
 * };
 * console.log((await gatePrs("/home/me/features/my-workspace", undefined, deps)).ok);
 * ```
 */
export interface Deps {
  /** Runs a host command and resolves with its output and exit code; never rejects. The process runner; tests swap it, and its type is internal. */
  run: Run;
  /** Runs the probe a `health_endpoint` names on a host port: a path, `redis`/`postgres`/`mysql`, or `""` for TCP. */
  probe: (
    port: number,
    health: string,
  ) => Promise<{
    /** True when the probe passed. */
    ok: boolean;
    /** What it saw, for the gate's row. */
    detail: string;
  }>;
  /** The machine's service registry (`~/.werkmeister/services.yaml`). The registry as loaded from services.yaml; its shape is internal. */
  services: ServicesConfig;
  /** The archetypes services build on. The archetypes as loaded from their files; their shape is internal. */
  archetypes: ArchetypeRegistry;
  /** The registry's `repos:`, keyed by code worktree directory name. The repos as loaded from services.yaml; their shape is internal. */
  repos: ReposConfig;
  /** Fixed tracker and statuses (tests); absent: the workspace's own, through its project. */
  tracker?: IssueTrackerStrategy;
  /** Where each lifecycle point moves the issue (issue_status.ts). */
  statuses?: IssueStatuses;
  /** Commit and push *paths* (relative to the workspace) on the record branch — nothing else that is dirty. */
  commitRecord: (
    ws: string,
    message: string,
    paths: string[],
  ) => Promise<{
    /** False when the commit or push failed. */
    ok: boolean;
    /** One report line: what was committed and pushed, or why not. */
    message: string;
  }>;
  /** *abandoned*: don't push a code branch that would hold only the handoff commit. */
  remove: (
    name: string,
    abandoned: boolean,
  ) => Promise<{
    /** The removal's report, printed as-is. */
    output: string;
  }>;
  /** Terminal sessions still open in the workspace, one line each. */
  terminals: (ws: string) => Promise<string[]>;
  /** The source clone that owns worktree *dir*; null when it cannot be resolved. */
  sourceOf: (dir: string) => Promise<string | null>;
  /** The PR file's callback fields for the session running `pr open`. */
  session: (ws: string) => Promise<Record<string, string>>;
  /**
   * Whether the terminal session is open (its hooks' record) or wrote its transcript lately.
   * A headless resume beside an open session forks its history: the open one never shows the turn.
   */
  sessionBusy: (ws: string, session: string, cwd: string | null) => Promise<boolean>;
  /** The registry as built from *worktree*'s own fragment for *repo* (registry_sync.ts), or null. The merged registry's shape is internal. */
  branchRegistry: (repo: string, worktree: string) => MergedRegistry | null;
  /** Regenerate the machine registry (registry_sync.ts); never throws. */
  syncRegistry: () => Step[];
  /** Each running feature and its local services; [] when docker can't be read. */
  runningServices: () => {
    /** The running feature's name. */
    feature: string;
    /** Its workspace's local services. */
    services: string[];
  }[];
  /** Stop the workspace's feature containers, *by* naming who for the stop record; one line, never throws. */
  stop: (ws: string, by: string) => Promise<string>;
  /** Whether the `pr watch` schedule is installed. Its state type is internal; only the CLI reads it. */
  prWatch: () => PrWatchScheduleState;
  /** Whether the daemon receives pushed GitHub events, which run a `pr watch` pass too. Absent: no. */
  pushedEvents?: () => Promise<boolean>;
  /** After a failed push or `gh pr create`: a line saying GitHub shows an outage, or null. Absent: none. */
  githubStatus?: () => Promise<string | null>;
  /** A GitHub App installation token for *repo* (`owner/name`), or null to run `gh` as the person. */
  ghToken?: (repo: string) => Promise<string | null>;
  /** `os.loadavg()` and the core count, read before and after each gate check. */
  hostLoad: () => {
    /** The 1, 5 and 15 minute load averages. */
    load: number[];
    /** Logical CPU count, to scale *load* against. */
    cores: number;
  };
  /** The Docker VM's load and cores, which the retry's wait reads on macOS and Windows; null when unreadable. */
  vmLoad: () => Promise<{
    /** The VM's 1, 5 and 15 minute load averages. */
    load: number[];
    /** The VM's CPU count, to scale *load* against. */
    cores: number;
  } | null>;
  /** Bytes available and total, read once before the gate starts anything. */
  hostMemory: () => {
    /** Bytes available now. */
    free: number;
    /** Bytes installed. */
    total: number;
  };
  /** Wait *ms* milliseconds; stubbed so tests don't wait. */
  sleep: (ms: number) => Promise<void>;
  /** One idle-reaper pass over every workspace. */
  reapIdle: () => Promise<{
    /** One report line per workspace stopped or started from the waiting queue; [] when nothing changed. */
    lines: string[];
  }>;
  /** Start one of the feature's services and wait for it; throws on failure. */
  startService: (
    ws: string,
    feature: string,
    service: string,
    composeName?: string,
    /** Throw `NO_CAPACITY` at once when there is no room, waiting for none. */
    noWait?: boolean,
  ) => Promise<void>;
  /** Write compose.gate.yml from *services*; the services whose compose.yml entry it changes. */
  gateCompose: (ws: string, feature: string, services: ServicesConfig) => string[];
  /** Host ports *services* would publish that something else binds. */
  portHolders: (
    ws: string,
    feature: string,
    services: string[],
  ) => Promise<
    {
      /** The host port already bound. */
      port: number;
      /** What binds it: a container name, or `a host process`. */
      holder: string;
    }[]
  >;
}

/**
 * The real {@link Deps}: host commands, the machine's registry, the workspace's
 * own tracker, git and Docker. Spread it and replace one seam to change only
 * that.
 *
 * @param opts - `detached: true` for a run no session waits on: its services
 *   then wait for room up to 4 hours in all, not 30 minutes.
 * @returns A fresh set; the gate's capacity wait counts from this call.
 * @throws `Error` when the machine's `services.yaml` is missing: it reads the
 *   registry now, as {@link gatePrs} and the others do when you leave `deps` out.
 *
 * @example
 * ```ts
 * import { defaultDeps, openPrs } from "werkmeister-core/sdk";
 *
 * const deps = { ...defaultDeps(), stop: async () => "kept the containers running" };
 * console.log((await openPrs("/home/me/features/my-workspace", undefined, deps)).ok);
 * ```
 */
export function defaultDeps(opts: { detached?: boolean } = {}): Deps {
  // Built once per command, so the wait is a total across its starts, not per start (SW-869).
  const capacityDeadline =
    Date.now() + (opts.detached ? DETACHED_CAPACITY_WAIT_MS : GATE_CAPACITY_WAIT_MS);
  return {
    run: execRun,
    probe: checkForwardHealth,
    services: loadServices(),
    archetypes: loadArchetypes(),
    repos: loadReposConfig(),
    commitRecord: commitAndPushRecord,
    remove: (name, abandoned) =>
      removeWorkspace(name, {
        closedOut: true,
        abandon: abandoned ? "close-out --abandon" : undefined,
      }),
    // A fixture's sessions are none of the host's; don't read its process table (SW-482).
    terminals: async (ws) => (process.env["WERKMEISTER_FIXTURE"] ? [] : openTerminalSessions(ws)),
    sourceOf: async (dir) => (await worktreeSources([dir]))[0] ?? null,
    session: (ws) => callbackFields(ws, process.env),
    sessionBusy: async (ws, session, cwd) => {
      if (liveSessions(ws).some((s) => s.sessionId === session)) return true;
      const s = await resolveSessionSource(path.basename(ws), session, cwd ?? undefined).catch(
        () => null,
      );
      return (
        s?.sessionId === session &&
        !!s.updatedAt &&
        Date.now() - Date.parse(s.updatedAt) < SESSION_BUSY_MS
      );
    },
    branchRegistry: (repo, worktree) => branchRegistry(repo, worktree),
    // generatedOnly: a sync on merge never converts a hand-written registry behind the person's back (SW-340).
    syncRegistry: () => syncRegistry({ generatedOnly: true }),
    runningServices: () =>
      (runningFeatures() ?? []).map((r) => ({
        feature: r.feature,
        services: readServicesFromWorkspace(r.workspace),
      })),
    stop: stopWorkspace,
    prWatch: () => prWatchScheduleState(),
    pushedEvents: async () => (await daemonStatus())?.receivingEvents === true,
    // A fixture never calls out to githubstatus.com.
    githubStatus: async () => (isFixture() ? null : githubOutage()),
    ghToken: (repo) => appInstallationToken(repo),
    hostLoad: readHostLoad,
    vmLoad: readVmLoad,
    hostMemory: readHostMemory,
    sleep: (ms) => delay(ms),
    reapIdle: async () => {
      const minutes = idleStopMinutes();
      const { lines } = minutes ? await stopIdle(minutes) : { lines: [] };
      // The tick is the wake-up for a queue no stop has drained (SW-181).
      const granted = await grantWaiters().catch((e: Error) => [`waiting queue: ${e.message}`]);
      return { lines: [...lines, ...granted.map((f) => `${f}: started from the waiting queue`)] };
    },
    startService: (ws, feature, service, composeName, noWait) =>
      startService(feature, ws, service, composeName, {
        skipCurrentSetups: true,
        waitMs: Math.max(0, capacityDeadline - Date.now()),
        noWait,
      }),
    portHolders: (ws, feature, services) => portHolders(feature, ws, services),
    gateCompose: (ws, feature, services) =>
      renderGateCompose(
        feature,
        Number(readEnv(ws, "WERKMEISTER_SLOT")),
        readServicesFromWorkspace(ws),
        services,
        ws,
      ),
  };
}

/** The tracker and statuses that move *ref*, the issue of the workspace whose config is *cfg*. */
function trackingOf(
  cfg: Record<string, unknown> | null,
  ref: string,
  deps: Deps,
): { tracker: IssueTrackerStrategy; statuses: IssueStatuses } {
  const at = { project: projectOf(cfg), text: ref };
  return {
    tracker: deps.tracker ?? issueTracker(at),
    statuses: deps.statuses ?? issueStatuses(at),
  };
}

/** *move* with *ref*'s tracker; no project for it is a warning line, so the PR or close-out goes on. */
async function withTracking(
  cfg: Record<string, unknown> | null,
  ref: string,
  deps: Deps,
  move: (t: { tracker: IssueTrackerStrategy; statuses: IssueStatuses }) => Promise<string>,
): Promise<string> {
  let t: ReturnType<typeof trackingOf>;
  try {
    t = trackingOf(cfg, ref, deps);
  } catch (e) {
    if (e instanceof ProjectError) return `${ref} not moved: ${e.message}`;
    throw e;
  }
  return move(t);
}

/** Stop *ws*'s feature containers, keeping slot and volumes (SW-39). */
async function stopWorkspace(ws: string, by: string): Promise<string> {
  const feature = readEnv(ws, "FEATURE");
  if (!feature) return "containers already stopped";
  try {
    await stopFeature(feature, { by });
    return "containers stopped (slot and volumes kept; `werkmeister feature up` resumes)";
  } catch (e) {
    if ((e as { code?: string }).code === "NOT_RUNNING") return "containers already stopped";
    return `could not stop containers — ${(e as Error).message}`;
  }
}

/** Well inside the shortest sane idle_stop_minutes, so a running gate always reads as busy. */
const EXEC_BEAT_MS = 60_000;
/** A test row's default limit: execRun's own host limit, so no row that passed before can fail on it (SW-1338). */
const DEFAULT_TEST_TIMEOUT_S = 1800;

/**
 * SW-1603: record that a gate which *began* then stops the *containers* it started, for a second gate in this
 * workspace. A whole-feature stop recorded during the gate stays: it took them down first, and its session may
 * still hear of it.
 */
function recordGateStop(ws: string, containers: string[], began: number): void {
  const last = readLastStop(ws);
  if (last && !last.containers && Date.parse(last.at) >= began) return;
  const why = "a `pr gate` or `pr open` that ended, and stops what it started";
  try {
    const at = new Date().toISOString();
    writeLastStop(ws, { at, why, killed: [], asked: true, containers });
  } catch {
    // a missing dot-dir must not fail the gate
  }
}

/** Record that the gate is about to `docker exec`, so the idle reaper keeps the containers. */
function touchExecMarker(ws: string): void {
  try {
    fs.writeFileSync(lastExecMarker(ws), "");
  } catch {
    // a missing dot-dir must not fail the gate
  }
}

/**
 * This PR file's gate runs in this workspace so far, then one more: `gate.start`'s `retry` (SW-778).
 * Counted per PR file, since `pr gate` gates each in turn and the second repo's first run is no rerun (SW-1001).
 * Kept in the workspace, not counted from the metrics log, so a re-created workspace of the same name starts at 0.
 */
// shortcut: read-then-write, two gates starting together in one workspace get the same retry; lock it if that shows in the data.
function nextGateRun(ws: string, stem: string): number {
  const file = path.join(dotDir(ws), `gate-runs-${stem}`);
  let n = 0;
  try {
    n = Number.parseInt(fs.readFileSync(file, "utf8"), 10) || 0;
  } catch {
    // no runs yet
  }
  try {
    fs.writeFileSync(file, `${n + 1}\n`);
  } catch {
    // a lost count must not fail the gate
  }
  return n;
}

/**
 * SW-1389: the Mac-load reruns this PR file's gate has asked for since its last pass. Kept in the
 * workspace as `nextGateRun`'s count is; `"count"` adds one, `null` clears it. Returns the count before.
 */
function macLoadReruns(ws: string, stem: string, op?: "count" | null): number {
  const file = path.join(dotDir(ws), `mac-load-reruns-${stem}`);
  let n = 0;
  try {
    n = Number.parseInt(fs.readFileSync(file, "utf8"), 10) || 0;
    if (op === null) fs.rmSync(file, { force: true });
  } catch {
    // none yet
  }
  try {
    if (op === "count") fs.writeFileSync(file, `${n + 1}\n`);
  } catch {
    // a lost count must not fail the gate
  }
  return n;
}

// ---- PR files --------------------------------------------------------------

// ---- Gate ------------------------------------------------------------------

/**
 * One row of a PR file's gate.
 *
 * @example
 * ```ts
 * import { type GateCheck, gatePrs } from "werkmeister-core/sdk";
 *
 * const { gates = [] } = await gatePrs("/path/to/workspace");
 * const failed: GateCheck[] = gates.flatMap((g) => g.checks).filter((c) => !c.ok);
 * ```
 */
export interface GateCheck {
  /** The row's name, e.g. `acceptance`, or `test <service>` for a service's tests. */
  name: string;
  /** False when the row failed. */
  ok: boolean;
  /** What the row found, for a person to read. */
  detail: string;
  // SW-668, SW-1606
  /** Failed only for want of capacity or Docker, or for a container that lack never brought up. */
  retry?: true;
}
export interface GateResult {
  ok: boolean;
  checks: GateCheck[];
  /** Failed, and every failure is a capacity wait or Docker's: rerun, not a FAIL of the change (SW-668). */
  retry?: true;
  /** Docker dropped or was unreachable under a row or a start (SW-1606). */
  dockerDropped?: true;
  /** Set when the budget didn't hold the services together, so they ran in turns: the containers stopped between (SW-1640). */
  inTurns?: string[];
  /** `none` when the release check ran and found nothing to bump: the merge ships without a tag (SW-193). */
  release?: "none";
}

// ponytail: reads changesets' wording, since its status exits 0 either way; another release tool never matches and waits for a tag.
const nothingToBump = (out: string): boolean =>
  /NO packages to be bumped/.test(out) && !/\bPackages to be bumped at \w+:/.test(out);

const PASS_CELL = /\|\s*PASS\s*\|/;
const FAIL_CELL = /\|\s*FAIL\s*\|/;

const CELL_FORMAT =
  "each row needs a result cell that is exactly `PASS` or `FAIL`, evidence in its own column: `| criterion | PASS | evidence |`";

const cellsOf = (row: string): string[] =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());

interface TableRow {
  cell: string;
  row: string;
  /** The nearest markdown heading above the row, or "" (SW-390). */
  heading: string;
}

const HEADING = /^#{1,6}\s/;

const CODE_SPAN = /(`+)[^\n]*?\1/g;

/** A code fence's line. A backtick one holds no other backtick: with one it is inline code. */
const FENCE = /^(`{3,}(?!.*`)|~{3,})(.*)$/;

/** Given a text's trimmed lines in order: whether each is a code fence's line or inside one. */
function fenceReader(): (line: string) => boolean {
  let open = "";
  return (line) => {
    const mark = FENCE.exec(line);
    if (!open) open = mark?.[1] ?? "";
    else if (mark && !mark[2] && mark[1].startsWith(open)) {
      open = "";
      return true;
    }
    return open !== "";
  };
}

/** *text*'s headings and table lines, all else blank: a cell quoted in prose or a fence is no result (SW-1512). */
function tableLines(text: string): string {
  const fenced = fenceReader();
  let table = false;
  const lines = text.split("\n").map((l) => l.trim());
  const separator = (l = "") => /^[\s:|-]+$/.test(l) && l.includes("-") && l.includes("|");
  return lines
    .map((line, i) => {
      if (fenced(line)) {
        table = false;
        return "";
      }
      // A table runs from the line above its `---|---` to a blank line or another block.
      if (!line || HEADING.test(line) || /^([-*+>]|\d+[.)])\s/.test(line)) table = false;
      else if (line.includes("|") && separator(lines[i + 1])) table = true;
      // Markdown needs no outer pipes; what reads the rows does.
      if (table && line.includes("|"))
        return `${line.startsWith("|") ? "" : "| "}${line}${line.endsWith("|") ? "" : " |"}`;
      return HEADING.test(line) || line.startsWith("|") ? line : "";
    })
    .join("\n");
}

/** The result cell of every row in a table whose header names a `result` column (SW-247). */
function resultCells(text: string): TableRow[] {
  const lines = text.split("\n").map((l) => l.trim());
  const rows: TableRow[] = [];
  let heading = "";
  for (let i = 0; i + 1 < lines.length; i++) {
    if (HEADING.test(lines[i])) heading = lines[i];
    if (!lines[i].startsWith("|") || !/^\|[\s:|-]+\|$/.test(lines[i + 1])) continue;
    const col = cellsOf(lines[i]).findIndex((c) => c.toLowerCase() === "result");
    for (i += 2; lines[i]?.startsWith("|"); i++)
      if (col >= 0) rows.push({ cell: cellsOf(lines[i])[col] ?? "", row: lines[i], heading });
  }
  return rows;
}

/** The first line with a `| FAIL |` cell, in any table, and its heading. */
function failCellRow(text: string): TableRow | null {
  let heading = "";
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (HEADING.test(line)) heading = line;
    else if (FAIL_CELL.test(line.replace(CODE_SPAN, "")))
      return { cell: "FAIL", row: line, heading };
  }
  return null;
}

/** Where a row is, so the first failed run names the table to fix (SW-390). */
const rowAt = (r: TableRow) => `${r.heading ? ` under "${r.heading}"` : ""}: ${r.row}`;

/** With *manual*, a `MANUAL` result (a criterion only the reviewer can check, SW-155) passes and is collected there. */
function passTable(text: string, manual?: TableRow[]): string | null {
  const tables = tableLines(text);
  const results = resultCells(tables);
  const fail = failCellRow(tables) ?? results.find((r) => r.cell.startsWith("FAIL"));
  if (fail) return `has a FAIL row${rowAt(fail)}`;
  if (manual) manual.push(...results.filter((r) => r.cell === "MANUAL"));
  const other = results.find((r) => r.cell !== "PASS" && !(manual && r.cell === "MANUAL"));
  if (other !== undefined)
    return `has a result \`${other.cell}\` that is neither PASS nor FAIL${rowAt(other)} — ${CELL_FORMAT}`;
  if (!PASS_CELL.test(tables.replace(CODE_SPAN, ""))) return `has no PASS row — ${CELL_FORMAT}`;
  return null;
}

/** exercise.md without its `Baseline…` sections: the bug as recorded before the fix, not a result (SW-941). */
function dropBaseline(text: string): string {
  let level = 0; // the open Baseline heading's level; a heading as high or higher closes it
  const fenced = fenceReader(); // a `# baseline` shell comment in a code block is no heading
  return text
    .split("\n")
    .filter((line) => {
      const h = fenced(line.trim()) ? null : /^(#{1,6})\s+(.*)/.exec(line.trim());
      if (h && level && h[1].length <= level) level = 0;
      if (h && !level && /^baseline\b/i.test(h[2])) level = h[1].length;
      return !level;
    })
    .join("\n");
}

function stagesCheck(ws: string): GateCheck {
  const prDir = prFileDir(ws);
  if (!fs.existsSync(path.join(ws, "stages"))) {
    const open = openDecisions(ws).map((n) => path.basename(n.path));
    return {
      name: "stages",
      ok: open.length === 0,
      detail: open.length ? `open decision notes: ${open.join(", ")}` : "no open decisions",
    };
  }
  const own = prDir ? path.basename(path.dirname(prDir)) : "";
  // Stage folders only: a Finder `.DS_Store` or other loose entry is no stage (SW-1347).
  const empty = fs
    .readdirSync(path.join(ws, "stages"), { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort()
    .filter((d) => d < own)
    .filter((d) => {
      try {
        return !fs
          .readdirSync(path.join(ws, "stages", d, "output"))
          .some((f) => !f.startsWith("."));
      } catch {
        return true;
      }
    });
  return {
    name: "stages",
    ok: empty.length === 0,
    detail: empty.length ? `no output yet: ${empty.join(", ")}` : "every earlier stage has output",
  };
}

const ISSUE_KEY = /\b[A-Z][A-Z0-9]+-\d+\b|#\d+\b|\/issues\/\d+/;

/** `Options:`, or a few words ending in `options:` (SW-1550); those need the colon, or a wrapped sentence matches. */
const OPTIONS_HEAD = /^\s*(\*\*)?(options:?(\*\*)?:?|([\w']+ ){1,3}options(:(\*\*)?|\*\*:))\s*$/i;

/** SW-490: a decided question that defers work to a follow-up must name its issue, or nobody files it. */
function followUpsCheck(ws: string): GateCheck | null {
  const stages = path.join(ws, "stages");
  if (!fs.existsSync(stages)) return null;
  const unnamed: string[] = [];
  for (const d of fs.readdirSync(stages).sort()) {
    const p = path.join(stages, d, "output", "decisions.md");
    if (!fs.existsSync(p)) continue;
    let heading = "";
    let body: string[] = [];
    let alternatives: string[] = [];
    let optionLines: string[] = [];
    const flush = () => {
      // The option the answer names ("option B") still speaks for it.
      const chosen = /\boption ([A-Z])\b/i.exec(body.join("\n"))?.[1];
      const picked = chosen
        ? optionLines.filter((l) =>
            new RegExp(`^\\s*(?:[-*+]|\\d+[.)])\\s+\\**${chosen}\\b`, "i").test(l),
          )
        : [];
      if (/\b(alternative|other option)\b/i.test(body.join("\n"))) picked.push(...alternatives);
      const text = [...body, ...picked].join("\n");
      if (
        /status:\s*decided/i.test(text) &&
        /follow-?ups?\b/i.test(text) &&
        !/\bno follow-?ups?\b/i.test(text) &&
        // "PR file" and "snapshot file" are everywhere in these notes: only a filing or deferring verb counts.
        /\b(filed?\s+(a|an|as|it|them)|defer(red)?)\b/i.test(text) &&
        !ISSUE_KEY.test(`${heading}\n${text}`)
      )
        unnamed.push(`${d}: ${heading || "(no heading)"}`);
    };
    // SW-1192: an `Options:` list holds every option, chosen or not; only the decided answer promises.
    let options = false;
    // Inside an `Alternative:` or `Other option:` paragraph: an option nobody chose (SW-1540, SW-1694).
    let alternative = false;
    for (const line of fs.readFileSync(p, "utf8").split("\n")) {
      if (!line.trim() || HEADING.test(line.trim())) alternative = false;
      else if (/^\s*([-*+]\s+)?(\*\*)?(alternative|other option)s?(\*\*)?:/i.test(line))
        alternative = true;
      // The decision itself, right below: it ends the paragraph and speaks for the answer.
      else if (alternative && DECISION_LINE.test(line)) alternative = options = false;
      if (alternative) {
        options = true;
        alternatives.push(line);
        optionLines.push(line); // a lettered option in the same list can still be the chosen one
        continue;
      }
      if (HEADING.test(line.trim())) {
        flush();
        heading = line.trim();
        body = [];
        alternatives = [];
        optionLines = [];
        options = false;
      } else if (OPTIONS_HEAD.test(line)) options = true;
      else if (options && (!line.trim() || /^\s+\S|^\s*([-*+]|\d+[.)])\s/.test(line)))
        optionLines.push(line);
      else {
        options = false;
        body.push(line);
      }
    }
    flush();
  }
  return {
    name: "follow-ups",
    ok: unnamed.length === 0,
    detail: unnamed.length
      ? `decisions.md promises a follow-up with no issue key: ${unnamed.join("; ")} — file it (\`werkmeister issue create\`) and write its key there`
      : "every promised follow-up names its issue",
  };
}

/** `Decided:`, also with a note before the colon: `**Decided (approved in chat 2026-12-26):**`. */
const DECISION_LINE =
  /^\s*([-*+]\s+)?(\*\*)?(status|decided|decision|answer|chosen)(\*\*)?(\s*\([^)]*\))?(\*\*)?:/i;

function exerciseFile(ws: string): string | null {
  if (!fs.existsSync(path.join(ws, "stages"))) {
    const p = path.join(dotDir(ws), "notes", "exercise.md");
    return fs.existsSync(p) ? p : null;
  }
  // `verify.md` is the name before decision 11.
  return stageOutput(ws, ["exercise.md", "verify.md"]);
}

/** The first stage output named one of *names* (tried in order), in stage order. */
function stageOutput(ws: string, names: string[]): string | null {
  for (const name of names) {
    for (const d of fs.readdirSync(path.join(ws, "stages")).sort()) {
      const p = path.join(ws, "stages", d, "output", name);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

/** A workspace opts in to the review check when init wrote the SW-388 review step into a stage contract. */
function reviewRequired(ws: string): boolean {
  const stages = path.join(ws, "stages");
  if (!fs.existsSync(stages)) return false;
  return fs.readdirSync(stages).some((d) => {
    try {
      return fs.readFileSync(path.join(stages, d, "CONTEXT.md"), "utf8").includes("review.md");
    } catch {
      return false;
    }
  });
}

/**
 * The longest `path_mappings` or `no_service_paths` prefix covering *file*: its services,
 * `null` for a no-service path (e.g. .github), `undefined` when nothing covers it.
 */
function mappingFor(file: string, repo: RepoEntry): string[] | null | undefined {
  const mappings: [string, string[] | null][] = [
    ...Object.entries(repo["path_mappings"] ?? {}).map(([p, s]): [string, string[]] => [
      p,
      [s].flat(),
    ]),
    ...((repo["no_service_paths"] ?? []) as string[]).map((p): [string, null] => [
      p.replace(/\/+$/, ""),
      null,
    ]),
  ];
  return mappings
    .filter(([p]) => file === p || file.startsWith(p + "/"))
    .sort((a, b) => b[0].length - a[0].length)[0]?.[1];
}

/** Services whose files the branch changed; a file no mapping covers touches the whole repo. */
export function mapTouched(files: string[], repo: RepoEntry): string[] {
  const out = new Set<string>();
  for (const f of files) {
    const hit = mappingFor(f, repo);
    if (hit === undefined) for (const s of (repo["services"] ?? []) as string[]) out.add(s);
    else if (hit !== null) for (const s of hit) out.add(s);
  }
  return [...out].sort();
}

/** The changed files no mapping covers: each one makes the gate test every service (SW-563). */
export function unmappedFiles(files: string[], repo: RepoEntry): string[] {
  return files.filter((f) => mappingFor(f, repo) === undefined);
}

/** SW-1444: *dir* is a worktree of the repo that holds the standards tree, and *files* are all in that tree. */
async function inStandardsTree(dir: string, files: string[], deps: Deps): Promise<boolean> {
  const locate = async (at: string) => {
    const args = ["rev-parse", "--path-format=absolute", "--git-common-dir", "--show-prefix"];
    const r = await deps.run("git", ["-C", at, ...args]);
    const [common = "", prefix = ""] = r.code ? [] : r.stdout.split("\n");
    return { common, prefix };
  };
  const [here, tree] = [await locate(dir), await locate(standardsDirPath())];
  return (
    here.common !== "" &&
    here.common === tree.common &&
    files.every((f) => f.startsWith(tree.prefix))
  );
}

type Rendered = {
  services: ServicesConfig;
  repos: Record<string, RepoEntry>;
  setup_services: ServicesConfig;
  infrastructure?: Record<string, unknown>;
  caches?: Record<string, unknown>;
  archetypes?: Record<string, unknown>;
};

/**
 * What the repo's own fragment changes for its gate (SW-573): its services whose rendered
 * entries, or the archetypes they name (SW-1168), differ from the base's (*before*), or `all`
 * naming the change that reaches every
 * service (a `repo:` key, its own `setup_services`, an `infrastructure:` or `caches:` entry,
 * SW-665). A mapping change counts only when it
 * moves a file of this diff: otherwise it changes no test.
 */
export function fragmentTouched(
  dir: string,
  files: string[],
  branch: Rendered,
  before: Rendered,
): { all: string | null; services: string[] } {
  const br = branch.repos[dir] ?? {};
  const mr = before.repos[dir] ?? {};
  const mappingKeys = ["path_mappings", "no_service_paths"];
  // Deep: a list mapping is a new array on each side (SW-1087).
  const moved = files.some((f) => !isDeepStrictEqual(mappingFor(f, br), mappingFor(f, mr)));
  const reasons = [...new Set([...Object.keys(br), ...Object.keys(mr)])]
    .filter((k) => k !== "services" && !isDeepStrictEqual(br[k], mr[k]))
    .filter((k) => moved || !mappingKeys.includes(k))
    .sort()
    .map((k) => `repo: ${k}`);
  const ownSetup = (m: ServicesConfig) => Object.keys(m).filter((n) => m[n]?.["repo"] === dir);
  const setup = [
    ...new Set([...ownSetup(branch.setup_services), ...ownSetup(before.setup_services)]),
  ];
  for (const n of setup.sort())
    if (!isDeepStrictEqual(branch.setup_services[n], before.setup_services[n]))
      reasons.push(`setup_services: ${n}`);
  // Both sides hold the same other fragments, so a difference is this repo's (SW-665).
  for (const section of ["infrastructure", "caches"] as const) {
    const b = branch[section] ?? {};
    const m = before[section] ?? {};
    for (const n of [...new Set([...Object.keys(b), ...Object.keys(m)])].sort())
      if (!isDeepStrictEqual(b[n], m[n])) reasons.push(`${section}: ${n}`);
  }
  const archetypeOf = (r: Rendered, s: string) => r.archetypes?.[r.services[s]?.archetype ?? ""];
  const services = ((br["services"] ?? []) as string[])
    .filter(
      (s) =>
        !isDeepStrictEqual(branch.services[s], before.services[s]) ||
        !isDeepStrictEqual(archetypeOf(branch, s), archetypeOf(before, s)),
    )
    .sort();
  return { all: reasons.length ? reasons.join(", ") : null, services };
}

const LOCKFILE = "pnpm-lock.yaml";

/**
 * What a pnpm-lock.yaml change reaches (SW-696): the importers whose entries differ from the
 * base's, or `all` naming a change that reaches every importer — a top-level setting, or a
 * `packages:`/`snapshots:` key on both sides whose value changed (pnpm gives a new version or
 * peer set a new key, so only an existing entry can change an unchanged importer's tree).
 * `null` when either side is not a lockfile.
 */
export function lockfileTouched(
  base: string,
  branch: string,
): { all: string | null; importers: string[] } | null {
  let m: Record<string, Record<string, unknown>>;
  let b: typeof m;
  try {
    m = YAML.parse(base);
    b = YAML.parse(branch);
  } catch {
    return null;
  }
  if (!m || !b || typeof m !== "object" || typeof b !== "object") return null;
  const changed = (x: Record<string, unknown> = {}, y: Record<string, unknown> = {}) =>
    [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(
      (k) => !isDeepStrictEqual(x[k], y[k]),
    );
  const reasons = [
    ...changed(m, b).filter((k) => !["importers", "packages", "snapshots"].includes(k)),
    ...["packages", "snapshots"].flatMap((s) =>
      changed(m[s], b[s])
        .filter((k) => m[s]?.[k] !== undefined && b[s]?.[k] !== undefined)
        .map((k) => `${s}: ${k}`),
    ),
  ];
  const all = reasons.length
    ? `${reasons.slice(0, 3).join(", ")}${reasons.length > 3 ? ", …" : ""}`
    : null;
  return { all, importers: changed(m["importers"], b["importers"]).sort() };
}

function readEnv(ws: string, key: string): string {
  try {
    return readEnvFile(path.join(ws, ".env"))[key] ?? "";
  } catch {
    return ""; /* unreadable .env */
  }
}

/** SW-1197: a passing tested gate on one worktree, which `pr open` reuses on the same files, base and commands. */
interface GatePass {
  /** SW-1610: the git tree of the files it tested, committed or not, so committing them keeps the pass. */
  tree: string;
  base: string;
  base_sha: string;
  commands: string[];
  commands_sha256: string;
  at: string;
  by: "pr gate --tests" | "pr gate" | "pr open";
}
type GateKey = Omit<GatePass, "at" | "by">;
/** What gateChecks hands back to runGate: the key once it reached the rows, whether it reused a pass, and the rows it kept (SW-1626). */
type PassState = { key?: GateKey; reused?: boolean; kept?: Record<string, string> };

const gatePassPath = (ws: string, dir: string) => path.join(logsDir(ws), `gate-pass-${dir}.json`);
const commandsSha = (commands: string[]) =>
  createHash("sha256").update(commands.join("\n")).digest("hex");

function readGatePass(ws: string, dir: string): GatePass | null {
  try {
    const p = JSON.parse(fs.readFileSync(gatePassPath(ws, dir), "utf8")) as GatePass;
    // A record from before SW-1610 has no `tree`.
    return typeof p.tree === "string" && typeof p.commands_sha256 === "string" ? p : null;
  } catch {
    return null;
  }
}

/** Writes or drops the record; a failure only costs the next `pr open` a rerun. */
function saveGatePass(ws: string, dir: string, pass: GatePass | null): void {
  try {
    if (!pass) fs.rmSync(gatePassPath(ws, dir), { force: true });
    else {
      fs.mkdirSync(logsDir(ws), { recursive: true });
      fs.writeFileSync(gatePassPath(ws, dir), `${JSON.stringify(pass, null, 2)}\n`);
    }
  } catch {
    /* best effort */
  }
}

/** SW-1626: the rows that passed in a gate that ended `retry later`, each with when, for the next run on the same key. */
type GateRows = GateKey & { rows: Record<string, string> };

const gateRowsPath = (ws: string, dir: string) => path.join(logsDir(ws), `gate-rows-${dir}.json`);

function readGateRows(ws: string, dir: string): GateRows | null {
  try {
    const r = JSON.parse(fs.readFileSync(gateRowsPath(ws, dir), "utf8")) as GateRows;
    const rows = Object.values(r.rows);
    return typeof r.tree === "string" && rows.every((at) => typeof at === "string") ? r : null;
  } catch {
    return null;
  }
}

/** Keeps the passed rows of a gate that ended `retry later`, else drops the record; a failure only costs a rerun. */
function saveGateRows(ws: string, dir: string, pass: PassState, retried: GateCheck[] | null): void {
  try {
    if (!pass.key || !retried) {
      fs.rmSync(gateRowsPath(ws, dir), { force: true });
      return;
    }
    const at = new Date().toISOString();
    const rows = { ...pass.kept };
    for (const c of retried)
      if (c.ok && /^(lint|test .+)$/.test(c.name) && !c.detail.startsWith("skipped: "))
        rows[c.name] = at;
    fs.mkdirSync(logsDir(ws), { recursive: true });
    const record: GateRows = { ...pass.key, rows };
    fs.writeFileSync(gateRowsPath(ws, dir), `${JSON.stringify(record, null, 2)}\n`);
  } catch {
    /* best effort */
  }
}

/**
 * The line a detached *command* that gave up waiting ends with, naming the rows it did not test. An open
 * session is told it too: the command that followed the run may be long gone (SW-1626).
 */
export function detachedGaveUp(ws: string, command: string, lines: string[]): string {
  const why = lines.map((l) => /: gate retry later \((.+)\)$/.exec(l)?.[1]).find(Boolean);
  const names = lines.map((l) => /^ {2}- ([^:]+): /.exec(l)?.[1]);
  const untested = names.filter((n) => n && !/^(start |containers$|memory$)/.test(n));
  const message =
    `\`werkmeister ${command} --detach\` gave up${why ? ` (${why})` : ""}, which is no failure of the change. ` +
    `Not tested: ${untested.join(", ") || "every row"}. Give the same command again: it keeps lint and test rows ` +
    "that passed while the files, the base and the commands stay the same.";
  if (liveSessions(ws).length) writeNudge(ws, message);
  return message;
}

/**
 * End this process when it is signalled, its gate's markers with it, so a stopped gate neither reads as a run
 * in flight nor records the row its signal ended (SW-1552). For the CLI only: the MCP daemon also runs gates,
 * and has other workspaces' requests to finish first.
 */
export function stopGateOnSignal(ws: string): void {
  for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const)
    process.on(signal, () => {
      for (const marker of [lastExecMarker(ws), gateRunningMarker(ws)])
        fs.rmSync(marker, { force: true });
      process.stderr.write(`gate stopped by ${signal}; the running row stops too\n`);
      process.exit(128 + os.constants.signals[signal]);
    });
}

/**
 * The pre-PR gate for one repo. A container it had to start for the repo's
 * tests is stopped again, pass or fail; what was running before stays (SW-34).
 * One it recreated from the branch's settings is recreated from compose.yml (SW-118).
 * With *keepStarted*, a passing gate leaves its starts running instead (SW-1046).
 */
export async function runGate(
  ws: string,
  file: PrFile,
  deps: Deps = defaultDeps(),
  {
    testsOnly = false,
    rebase = false,
    keepStarted = false,
    leftUp = [],
    reuse = false,
  }: {
    testsOnly?: boolean;
    /** SW-1197: `pr open` skips the lint and test rows when a recorded pass matches. */
    reuse?: boolean;
    /** SW-1046: `pr open` re-gates next; stopping them would queue its starts for capacity again. The idle reaper still stops them. */
    keepStarted?: boolean;
    /** SW-1640: what this command's earlier gates started and left up, added to here; a turn may stop them. */
    leftUp?: string[];
    /** SW-857: rebase an unpushed branch behind its base, as `pr open` does. */
    rebase?: boolean;
  } = {},
): Promise<GateResult> {
  const started: string[] = [];
  const recreated: string[] = [];
  let result!: GateResult;
  // A row can outlast idle_stop_minutes; the scheduler then read the gate as not busy and a queue
  // head preempted its containers mid-run (SW-745, SW-738).
  const markRunning = () => {
    try {
      fs.writeFileSync(gateRunningMarker(ws), "");
    } catch {
      // a missing dot-dir must not fail the gate
    }
  };
  markRunning();
  const beat = setInterval(() => {
    touchExecMarker(ws);
    markRunning();
  }, EXEC_BEAT_MS);
  beat.unref();
  const workspace = path.basename(ws);
  const run = randomUUID();
  const startedMs = Date.now();
  const tag = runTag(ws);
  recordEvent({ event: "gate.start", workspace, run, retry: nextGateRun(ws, file.stem), ...tag });
  const pass: PassState = {};
  // Before any row: `pr open` may rebase, and a long test row is when the most work sits only on disk.
  const snapshot = await snapshotWip(repoDir(ws, file.dir), workspace, deps);
  try {
    result = await gateChecks(
      ws,
      file,
      deps,
      started,
      recreated,
      testsOnly,
      rebase,
      run,
      reuse,
      pass,
      leftUp,
    );
    result.checks.unshift(snapshot);
    // SW-1751: said here, since the commands that refuse are first needed when an open PR has a finding to fix.
    const own = ownWorktree(ws, file.dir, deps.run);
    if ("why" in own && own.unset)
      result.checks.push({
        name: "git config",
        ok: true,
        detail: `warning: pr hold, pr push and pr thread refuse while extensions.worktreeConfig is on: ${own.unset}`,
      });
  } finally {
    clearInterval(beat);
    // A pass whose files changed while the rows ran tested neither version: it neither writes nor drops the record.
    // SW-1277: a --tests table row reads the record branch, not the code, and `pr open` rechecks it, so it keeps the test pass.
    const passed = !!result?.checks.every(
      (c) => c.ok || (testsOnly && RECHECKED_ROWS.includes(c.name)),
    );
    if (passed) macLoadReruns(ws, file.stem, null);
    if (pass.key && !pass.reused) {
      const by = testsOnly ? "pr gate --tests" : rebase ? "pr open" : "pr gate";
      const now = passed || result?.retry ? await treeOrNone(repoDir(ws, file.dir), deps) : "";
      const same = now !== "" && now === pass.key.tree;
      saveGateRows(ws, file.dir, pass, result?.retry && same ? result.checks : null);
      if (!passed) saveGatePass(ws, file.dir, null);
      else if (now && now === pass.key.tree)
        saveGatePass(ws, file.dir, { ...pass.key, at: new Date().toISOString(), by });
      else if (now)
        result.checks.push({
          name: "tests",
          ok: true,
          detail: "the files changed while the gate ran: no pass recorded, `pr open` runs it again",
        });
    }
    fs.rmSync(path.join(ws, GATE_COMPOSE_FILE), { force: true });
    const feature = String(loadConfigFile(ws, null)["feature"] ?? readEnv(ws, "FEATURE")).trim();
    for (const svc of recreated) {
      let detail = `recreated ${svc} from the branch's container settings for the gate, then from ${COMPOSE_FILE} again`;
      try {
        await deps.startService(ws, feature, svc);
      } catch (e) {
        detail = `recreated ${svc} from the branch's container settings for the gate; could not restore it from ${COMPOSE_FILE} — ${e instanceof Error ? e.message : String(e)}`;
      }
      result?.checks.push({ name: "containers", ok: true, detail });
    }
    // Not after turns: the last one's container would leave no room for `pr open`'s first start (SW-1640).
    if (started.length && keepStarted && result?.ok && !result.inTurns) {
      leftUp.push(...started);
      result.checks.push({
        name: "containers",
        ok: true,
        detail: `started ${started.join(", ")} for the gate, left running for \`pr open\``,
      });
    } else if (started.length) {
      recordGateStop(ws, [...(result?.inTurns ?? []), ...started], startedMs);
      const stop = await deps.run("docker", ["stop", ...started]);
      result?.checks.push({
        name: "containers",
        ok: true,
        detail: stop.code
          ? `started ${started.join(", ")}; could not stop — ${stop.stderr.trim()}`
          : `started ${started.join(", ")} for the gate, stopped again`,
      });
    }
    // SW-405: the test rows' `test:coverage` reports, pass or fail; one written before this run measured other code.
    recordGateCoverage(repoDir(ws, file.dir), workspace, run, startedMs, tag.run_id);
    // The CLI's exit codes (pr.ts exitOf): 75 retry later; no result means gateChecks threw.
    const exit = result?.ok ? 0 : result?.retry ? 75 : 1;
    fs.rmSync(gateRunningMarker(ws), { force: true });
    recordEvent({ event: "gate.end", workspace, run, exit, ...tag });
  }
  return result;
}

/** The PR file's `repo:` must be the code worktree's origin; `gh pr create` fails obscurely otherwise (SW-194). */
/** SW-381: a fixture pushes, even a dry run, only to a local origin (its bare repo), never to GitHub. */
async function fixtureSkipsPush(dir: string, deps: Deps): Promise<boolean> {
  if (!isFixture()) return false;
  const origin = (await deps.run("git", ["-C", dir, "remote", "get-url", "origin"])).stdout.trim();
  return !/^(\/|\.|file:)/.test(origin);
}

// SW-410: during its incidents GitHub refuses SSH auth now and then; a try seconds later often works.
const TRANSIENT_PUSH =
  /Permission denied \(publickey\)|Could not read from remote repository|Connection (closed|reset|timed out)/;
const PUSH_RETRY_MS = [10_000, 30_000];
const GITHUB_HINT =
  "if `ssh -T git@github.com` fails too, GitHub may be having trouble (githubstatus.com); rerun `werkmeister pr open` once it passes";

const STATUS_URL = "https://www.githubstatus.com/api/v2/components.json";

/** Can *branch* be pushed? Missing access fails only after the whole gate otherwise (SW-408); a dry run writes nothing. */
async function pushCheck(dir: string, branch: string, deps: Deps) {
  if (await fixtureSkipsPush(dir, deps))
    return { ok: true, skipped: true, detail: "skipped (fixture, origin is not local)" };
  // --no-verify: a dry run still fires the pre-push hook, a test run on the host in a quick row.
  // `--`: the PR file names the branch, and `--no-dry-run` there would push for real.
  const args = ["push", "--dry-run", "--no-verify", "origin", "--", branch];
  const push = await deps.run("git", ["-C", dir, ...args]);
  const detail = push.code
    ? `${(push.stderr || push.stdout).trim()} — load a key (\`ssh-add\`) or fix origin's credentials, then rerun; ${GITHUB_HINT}`
    : `can push ${branch} to origin`;
  return { ok: push.code === 0, skipped: false, detail };
}

/** SW-1310: pushCheck for `pr gate --tests`, where the PR file, and so its `branch:`, may not exist yet. */
async function testsPushRow(dir: string, file: PrFile, deps: Deps): Promise<GateCheck> {
  const checkedOut = async () =>
    (await deps.run("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  const branch = String(file.fm["branch"] ?? "") || (await checkedOut()) || "HEAD";
  const { ok, detail } = await pushCheck(dir, branch, deps);
  // git compares the refs only once origin let it in: a fix folded into a pushed branch is no access failure.
  if (!ok && detail.includes("[rejected]"))
    return {
      name: "push",
      ok: true,
      detail: `can push ${branch} to origin (rewritten since the last push: \`werkmeister pr push\`)`,
    };
  return { name: "push", ok, detail };
}

/**
 * Fetch origin's *base* into `refs/remotes/origin/<base>`, and write no other ref (SW-1674): an agent can write a
 * PR file's `base:`, and one like `+main:refs/heads/x` is a refspec that writes another workspace's ref in the
 * shared clone. No tags, and no auto-repack there either (SW-1125).
 */
async function fetchBase(dir: string, base: string, deps: Pick<Deps, "run">, timeoutMs?: number) {
  // It would make the refspec a pattern that updates every branch.
  if (base.includes("*"))
    return { code: 1, stdout: "", stderr: `base: ${base} is not a branch name` };
  const quiet = ["-c", "gc.auto=0", "-c", "maintenance.auto=false"];
  const refspec = `+refs/heads/${base}:refs/remotes/origin/${base}`;
  const fetch = ["fetch", "-q", "--no-tags", "--", "origin", refspec];
  return deps.run("git", ["-C", dir, ...quiet, ...fetch], undefined, undefined, timeoutMs);
}

/**
 * SW-1660: `pr open` rebases an unpushed branch that is behind its base and tests the result again, so a
 * `pr gate --tests` pass on the old base is wasted. Says so before the rows; never fails the gate.
 */
async function warnBehindBase(ws: string, file: PrFile, dir: string, base: string, deps: Deps) {
  const git = (args: string[]) => deps.run("git", ["-C", dir, ...args]);
  const branch =
    String(file.fm["branch"] ?? "") ||
    (await git(["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  // A pushed branch is not rebased by `pr open`.
  const remote = `refs/remotes/origin/${branch}`;
  if ((await git(["rev-parse", "--verify", "-q", remote])).code === 0) return;
  // A worktree with no commit or edit of its own has no PR to open: `--tests` gates every worktree.
  const ahead = await git(["rev-list", "--count", `origin/${base}..HEAD`]);
  if (ahead.code === 0 && ahead.stdout.trim() === "0") {
    const status = await git(["status", "--porcelain"]);
    if (status.code === 0 && !status.stdout.trim()) return;
  }
  // When the fetch fails or takes over a minute, count against the origin/<base> already here.
  if (!(await fixtureSkipsPush(dir, deps))) await fetchBase(dir, base, deps, 60_000);
  const behind = await git(["rev-list", "--count", `HEAD..origin/${base}`]);
  const count = behind.code ? 0 : Number(behind.stdout.trim());
  if (count > 0)
    warn(
      `${file.dir}: ${count} commit${count === 1 ? "" : "s"} behind origin/${base}, and not pushed yet: \`werkmeister pr open\` will rebase it, when that applies cleanly, and run these tests again. ` +
        `To run them once, stop this run, commit any changes, \`git -C ${repoRel(ws, file.dir)} rebase --no-update-refs origin/${base}\`, and rerun`,
    );
}

/** Rows that say nothing about the code and that `pr open` checks again: under --tests, a failed one keeps the test pass. */
const RECHECKED_ROWS = ["exercise", "review", "push"];

/**
 * SW-1198: a failed push or `gh pr create` during a GitHub incident looks like any error, so the agent retries
 * at once. Reads githubstatus.com and names a non-operational Pull Requests or Git Operations component; null
 * when both are operational or the status call fails (network, timeout after 5 s, non-200, bad JSON).
 */
export async function githubOutage(fetchFn: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await fetchFn(STATUS_URL, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const { components } = (await res.json()) as {
      components: { name: string; status: string }[];
    };
    const bad = components.filter(
      (c) => ["Pull Requests", "Git Operations"].includes(c.name) && c.status !== "operational",
    );
    if (!bad.length) return null;
    return `GitHub ${bad.map((c) => `${c.name}: ${c.status}`).join(", ")}; nothing was created; retry when https://www.githubstatus.com shows it operational`;
  } catch {
    return null;
  }
}

async function pushWithRetry(dir: string, branch: string, deps: Deps) {
  const push = () => deps.run("git", ["-C", dir, "push", "-u", "origin", "--", branch]);
  let r = await push();
  for (const ms of PUSH_RETRY_MS) {
    if (r.code === 0 || !TRANSIENT_PUSH.test(r.stderr)) break;
    await deps.sleep(ms);
    r = await push();
  }
  return r;
}

async function repoCheck(
  ws: string,
  dir: string,
  file: PrFile,
  deps: Deps,
): Promise<[boolean, string]> {
  const got = String(file.fm["repo"] ?? "");
  const r = await deps.run("git", ["-C", dir, "remote", "get-url", "origin"]);
  const want = r.code === 0 ? originSlug(r.stdout) : null;
  if (!want)
    return [
      false,
      `cannot read ${file.dir}'s origin: ${r.stderr.trim() || r.stdout.trim() || "no URL"}`,
    ];
  return want.toLowerCase() === got.toLowerCase()
    ? [true, `repo: ${got}`]
    : [
        false,
        `PR file repo: is ${got || "missing"}, but ${file.dir}'s origin is ${want} — set repo: to ${want} (git -C ${repoRel(ws, file.dir)} remote get-url origin)`,
      ];
}

/**
 * SW-457: a grouped PR needs rebase and merge to keep one commit per ticket. A warning, never a
 * failure: on a squash-only base the way out (bypass, or change the ruleset) is the person's call.
 * shortcut: reads rulesets only, not the repo's own allow_rebase_merge; add it when a ruleset-less repo bites.
 */
async function mergeCheck(dir: string, file: PrFile, deps: Deps): Promise<string> {
  const base = String(file.fm["base"] ?? "main");
  const r = await deps.run(
    "gh",
    ["api", `repos/${String(file.fm["repo"] ?? "")}/rules/branches/${base}`],
    dir,
  );
  let rules: { type?: string; parameters?: Record<string, unknown> }[];
  try {
    if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`);
    rules = JSON.parse(r.stdout);
    if (!Array.isArray(rules)) throw new Error("not a list of rules");
  } catch (e) {
    return `warning: could not read ${base}'s rules — ${e instanceof Error ? e.message : String(e)}`;
  }
  // SW-462: a merge queue's method applies to every PR, whatever the PR rule allows.
  const queue = rules.find((x) => x.type === "merge_queue")?.parameters?.["merge_method"];
  if (queue !== undefined)
    return String(queue).toUpperCase() === "REBASE"
      ? `rebase allowed on ${base} (merge queue)`
      : `warning: ${base}'s merge queue merges with ${String(queue)}; a grouped PR needs rebase — say so at the top of the body and bypass the queue to rebase-merge it`;
  // One entry per active ruleset (org and repo); a method is allowed only when every rule allows it.
  for (const x of rules.filter((x) => x.type === "pull_request")) {
    const allowed = x.parameters?.["allowed_merge_methods"];
    if (Array.isArray(allowed) && !allowed.includes("rebase"))
      return `warning: ${base}'s ruleset allows ${allowed.join(", ") || "no method"} only; a grouped PR needs rebase and merge to keep one commit per ticket — allow rebase, or merge it another way`;
  }
  return `rebase allowed on ${base}`;
}

/**
 * SW-829: `pr open` and the ship move every `group:` member with the lead, so a member no commit
 * subject on the branch names would ship as Done. A warning like SW-457's: dropping it is the
 * person's call. Reads every PR file's worktree, since a member's commit may sit in another repo.
 */
async function groupCheck(
  ws: string,
  cfg: Record<string, unknown>,
  file: PrFile,
  deps: Deps,
): Promise<string> {
  const lead = issueIdOf(cfg);
  const members = groupOf(cfg).filter((m) => m !== lead);
  const ranges = new Map<string, string>();
  for (const f of readPrFiles(ws))
    ranges.set(f.dir, `origin/${String(f.fm["base"] ?? "main")}..HEAD`);
  const subjects: string[] = [];
  const empty: string[] = [];
  for (const [d, range] of ranges) {
    const r = await deps.run("git", ["-C", repoDir(ws, d), "log", "--format=%s", range]);
    if (r.code !== 0)
      return `warning: could not read ${d}'s commits in ${range} — ${(r.stderr || r.stdout).trim() || `exit ${r.code}`}`;
    subjects.push(...r.stdout.split("\n"));
    // SW-1297: a commit with no stat line changes nothing, and Rebase and merge drops it.
    const stat = await deps.run("git", [
      "-C",
      repoDir(ws, d),
      "log",
      "--no-merges",
      "--format=%x00%s",
      "--shortstat",
      range,
    ]);
    if (stat.code === 0)
      // The shortstat follows the subject line, so a subject saying "changed" can't hide an empty commit.
      for (const c of stat.stdout.split("\0").slice(1))
        if (!/\bchanged\b/.test(c.slice(c.indexOf("\n"))))
          empty.push(`"${c.split("\n")[0]}" (${d})`);
  }
  // SW-1297: a member verified with no code change ships no commit; the PR body lists it instead.
  const verified = verifiedNoChange(file.body);
  // A whole key, any case: SW-3 is not named by SW-30 or XSW-3; sw-3 is.
  const named = (key: string) => {
    const re = new RegExp(
      `(^|[^A-Za-z0-9-])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![0-9])`,
      "i",
    );
    return subjects.some((s) => re.test(s));
  };
  const missing = members.filter((m) => !named(m) && !verified.has(m.toUpperCase()));
  const emptyWarning = empty.length
    ? `warning: empty commit ${empty.join(", ")}: Rebase and merge drops it — drop the commit and list its ticket under "verified, no change:" in the PR body`
    : "";
  if (!missing.length) {
    const listed = members.filter((m) => !named(m));
    const ok = `every group: member has a commit${listed.length ? ` or is listed as verified, no change (${listed.join(", ")})` : ""}: ${members.join(", ")}`;
    return emptyWarning ? `${emptyWarning}\n${ok}` : ok;
  }
  const where = [...ranges].map(([d, range]) => `${range} (${d})`).join(", ");
  const branch = String(file.fm["branch"] ?? "");
  const comment = `Dropped from ${lead ? `${lead}'s` : "the"} grouped PR${branch ? ` (branch ${branch})` : ""}: no commit for it`;
  // shortcut: "To Do" is Jira's default; a GitHub tracker or a renamed status needs its own name, add a todo point if that bites.
  return [
    ...(emptyWarning ? [emptyWarning] : []),
    ...missing.map(
      (m) =>
        `warning: ${m} has no commit in ${where}, so it would ship as Done with this PR — list it under "verified, no change:" in the PR body if it needed none, else remove it from group: in .werkmeister/workspace.yml, then put it back: werkmeister issue update ${m} --status "To Do" --comment ${JSON.stringify(comment)}`,
    ),
  ].join("\n");
}

/**
 * The issue keys a PR body lists as verified with no code change: those on a line holding
 * `verified, no change` (any case) and on the list lines right after it, up to a blank line.
 */
export function verifiedNoChange(body: string): Set<string> {
  const keys = new Set<string>();
  let inList = false;
  for (const line of body.split("\n")) {
    // A line that starts `verified, no change:` opens a list; one naming it mid-line counts only its own keys.
    if (/^[\s>*_-]*verified, no change:/i.test(line)) inList = true;
    else if (!line.trim()) inList = false;
    const here = /verified, no change/i.test(line);
    if (inList || here)
      for (const k of line.match(/\b[A-Za-z][A-Za-z0-9]*-\d+\b/g) ?? []) keys.add(k.toUpperCase());
  }
  return keys;
}

const WIP_KEEP = 5;
const SHA = /^[0-9a-f]{40,64}$/;

/** Runs git in *dir* and returns its trimmed output; throws git's first error line. */
const gitOrThrow =
  (dir: string, deps: Pick<Deps, "run">, env?: Record<string, string>) =>
  async (...args: string[]) => {
    const r = await deps.run("git", ["-C", dir, ...args], undefined, env);
    if (r.code !== 0)
      throw new Error(r.stderr.trim().split("\n")[0] || `git ${args[0]} exit ${r.code}`);
    return r.stdout.trim();
  };
const sha = (s: string) => {
  if (!SHA.test(s)) throw new Error("no tree");
  return s;
};

/**
 * The git tree of *dir*'s files as they are on disk, untracked ones included: what `HEAD^{tree}` is once they
 * are all committed. Through a temporary index, so the worktree and its index stay untouched.
 */
async function diskTree(dir: string, deps: Pick<Deps, "run">): Promise<string> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wm-wip-"));
  try {
    const git = gitOrThrow(dir, deps, { GIT_INDEX_FILE: path.join(tmp, "index") });
    await git("read-tree", "HEAD");
    await git("add", "-A");
    return sha(await git("write-tree"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** diskTree, or "" when git fails: the gate then neither records nor reuses a pass (SW-1610). */
const treeOrNone = (dir: string, deps: Pick<Deps, "run">) => diskTree(dir, deps).catch(() => "");

/**
 * SW-1350: saves *dir*'s uncommitted tree, untracked files included, to `refs/werkmeister/wip/<workspace>/<time>`
 * in its source repo, leaving the worktree and its index untouched. sw-403 lost most of
 * a worktree mid-gate with its work only on disk. Never fails the gate: the row is always ok.
 */
export async function snapshotWip(
  dir: string,
  workspace: string,
  deps: Pick<Deps, "run">,
  keep = WIP_KEEP,
): Promise<GateCheck> {
  const row = (detail: string): GateCheck => ({ name: "snapshot", ok: true, detail });
  // A fixed identity: commit-tree fails on a machine or container with no user.name.
  const git = gitOrThrow(dir, deps, {
    GIT_AUTHOR_NAME: "werkmeister",
    GIT_AUTHOR_EMAIL: "werkmeister@localhost",
    GIT_COMMITTER_NAME: "werkmeister",
    GIT_COMMITTER_EMAIL: "werkmeister@localhost",
  });
  try {
    const tree = await diskTree(dir, deps);
    if (tree === (await git("rev-parse", "HEAD^{tree}"))) return row("nothing uncommitted");
    const prefix = `refs/werkmeister/wip/${workspace}/`;
    const list = async () =>
      (await git("for-each-ref", "--sort=-refname", "--format=%(refname) %(tree)", prefix))
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split(" "));
    // A rerun on the same tree, a damaged one above all, must not push the last good snapshot out.
    const [newest, newestTree] = (await list())[0] ?? [];
    if (newestTree === tree) return row(`unchanged since ${newest}`);
    const commit = sha(
      await git("commit-tree", tree, "-p", "HEAD", "-m", `werkmeister wip ${workspace}`),
    );
    const ref = prefix + new Date().toISOString().replace(/[-:.]/g, "");
    await git("update-ref", ref, commit);
    for (const [old] of (await list()).slice(keep)) await git("update-ref", "-d", old as string);
    // The ref is a whole tree on the pre-gate HEAD: checkout fits only there, cherry-pick after `pr open` rebased.
    return row(
      `saved uncommitted changes to ${ref} (restore: git checkout ${ref} -- . on its parent commit, or git cherry-pick --no-commit ${ref} after a rebase)`,
    );
  } catch (e) {
    return row(
      `could not save uncommitted changes — ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/**
 * SW-1355: true when every diff3 conflict block in *file* has its HEAD side equal to its base side (the
 * reverted commit's own lines) once whitespace is removed: a later commit only reformatted them.
 * shortcut: whitespace only; a formatter's added comma or parenthesis reads as a content conflict.
 */
function formattingOnly(file: string): boolean {
  let text: string;
  try {
    // A conflicted symlink is not followed out of the throwaway clone.
    if (!fs.lstatSync(file).isFile()) return false;
    text = fs.readFileSync(file, "utf8");
  } catch {
    return false;
  }
  const blocks = [
    ...text.matchAll(/^<{7}[^\n]*\n([\s\S]*?)^\|{7}[^\n]*\n([\s\S]*?)^={7}\n[\s\S]*?^>{7}/gm),
  ];
  const bare = (s: string) => s.replace(/\s+/g, "");
  return blocks.length > 0 && blocks.every(([, ours, base]) => bare(ours) === bare(base));
}

/**
 * SW-1139: each commit of a grouped PR must revert alone. sw-1116 found two that conflicted only at
 * review (one shared test file, adjacent lines), and fixing it meant rebuilding every commit. Each
 * commit is reverted in its own throwaway clone of HEAD, so HEAD and the working tree are untouched.
 * SW-1337: a clone, not `git worktree add`, which registered each copy in the shared `.git/worktrees`
 * of the host checkout every workspace uses, and left it there when the run was killed.
 */
export async function revertAloneCheck(
  dir: string,
  base: string,
  deps: Pick<Deps, "run">,
): Promise<[boolean, string]> {
  const range = `origin/${base}..HEAD`;
  const list = await deps.run("git", ["-C", dir, "rev-list", "--reverse", "--no-merges", range]);
  if (list.code !== 0)
    return [false, `cannot list commits in ${range} — ${(list.stderr || list.stdout).trim()}`];
  const shas = list.stdout.split("\n").filter(Boolean);
  if (shas.length < 2) return [true, `fewer than 2 commits in ${range}, nothing to check`];
  const head = (await deps.run("git", ["-C", dir, "rev-parse", "HEAD"])).stdout.trim();
  const failed: string[] = [];
  for (const sha of shas) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-revert-"));
    const wt = path.join(tmp, "wt");
    try {
      // --shared reads the source's objects in place and writes nothing into its .git.
      // No repo hook (post-checkout) runs on the host mid-gate, as with the auto-rebase.
      const clone = await deps.run("git", ["clone", "-q", "--shared", "--no-checkout", dir, wt]);
      const add =
        clone.code !== 0
          ? clone
          : await deps.run("git", [
              "-c",
              "core.hooksPath=/dev/null",
              "-C",
              wt,
              "checkout",
              "-q",
              "--detach",
              head,
            ]);
      if (add.code !== 0)
        return [false, `cannot make a throwaway clone — ${(add.stderr || add.stdout).trim()}`];
      // diff3 markers carry the commit's own side, so a formatting-only conflict can be told apart (SW-1355).
      const revert = ["-c", "merge.conflictStyle=diff3", "-C", wt, "revert", "--no-commit", sha];
      if ((await deps.run("git", revert)).code === 0) continue;
      const files = await deps.run("git", ["-C", wt, "diff", "--name-only", "--diff-filter=U"]);
      const subject = await deps.run("git", ["-C", dir, "log", "-1", "--format=%s", sha]);
      const conflicted = files.stdout.trim().split("\n").filter(Boolean);
      const drift =
        conflicted.length > 0 && conflicted.every((f) => formattingOnly(path.join(wt, f)));
      failed.push(
        `${sha.slice(0, 7)} ${subject.stdout.trim()} does not revert alone (conflicts in ${conflicted.join(", ") || "unknown files"})${drift ? `: formatting only — a later commit reformatted its lines. Fold two fixups: one on that commit putting the old form back, one on ${sha.slice(0, 7)} applying the new form, then werkmeister pr autosquash` : ""}`,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  if (!failed.length)
    return [true, `each of ${shas.length} commits reverts with no conflict (not built)`];
  const folds = await countFolds(dir, range.split("..")[0], deps);
  return [
    false,
    `${folds ? `${FOLD_ADVICE(folds)}\n` : ""}${failed.join("\n")}\nput each ticket's tests in a file of its own and keep tickets off adjacent lines, then rebuild the commits`,
  ];
}

// Moved beside hostLoadLimit so lifecycle's container starts can use it without an import cycle (SW-630).
export { waitForHostLoadNow };

function filterSplit(cmd: string): { rest: string; filters: Set<string> } {
  const tokens = cmd.trim().split(/\s+/);
  const filters = new Set<string>();
  const rest: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? "";
    if (t.startsWith("--filter=")) filters.add(t.slice("--filter=".length));
    else if (t === "--filter" && i + 1 < tokens.length) filters.add(tokens[++i] ?? "");
    else rest.push(t);
  }
  return { rest: rest.join(" "), filters };
}

/**
 * SW-574: covered service → the gate row that runs its tests too. A declared `test_covered_by` wins; else a
 * row whose command is the same but for a strict superset of `--filter`s (the widest wins). Chains end at a
 * row that runs; a cycle or a cover outside *rows* covers nothing.
 */
export function coveredRows(
  rows: Record<string, { cmd: string; coveredBy?: string }>,
): Record<string, string> {
  const names = Object.keys(rows).sort();
  const split = Object.fromEntries(names.map((n) => [n, filterSplit(rows[n]?.cmd ?? "")]));
  const direct = (a: string): string | undefined => {
    const by = rows[a]?.coveredBy;
    if (by && by !== a && rows[by]) return by;
    const own = split[a];
    if (!own?.filters.size) return undefined;
    return names
      .filter((b) => {
        const other = split[b];
        return (
          b !== a &&
          other?.rest === own.rest &&
          other.filters.size > own.filters.size &&
          [...own.filters].every((f) => other.filters.has(f)) &&
          // turbo and pnpm read `--filter=!x` as an exclusion, so an extra one narrows the run.
          [...other.filters].every((f) => own.filters.has(f) || !f.startsWith("!"))
        );
      })
      .sort((x, y) => (split[y]?.filters.size ?? 0) - (split[x]?.filters.size ?? 0))[0];
  };
  const out: Record<string, string> = {};
  for (const a of names) {
    const seen = new Set([a]);
    let at = direct(a);
    while (at && !seen.has(at)) {
      const next = direct(at);
      if (!next) break;
      seen.add(at);
      at = next;
    }
    if (at && !seen.has(at)) out[a] = at;
  }
  return out;
}

/** SW-1309: a workspace folder with no .git of its own has no record branch, so pr open can commit nothing. A row only when it fails. */
function recordRepoCheck(ws: string): GateCheck | null {
  return fs.existsSync(path.join(ws, ".git"))
    ? null
    : {
        name: "record",
        ok: false,
        detail: `${ws} is not a git repository, so the run's record has no branch: it was made with no workspace repo clone. Copy its stage outputs somewhere safe; a new workspace (after \`werkmeister machine setup\`) gets a record branch`,
      };
}

async function gateChecks(
  ws: string,
  file: PrFile,
  deps: Deps,
  started: string[],
  recreated: string[],
  // SW-316: the lint and test rows only, on the uncommitted tree, so implement sees container-only failures.
  testsOnly = false,
  rebase = false,
  run: string,
  reuse = false,
  pass: PassState = {},
  leftUp: string[] = [],
): Promise<GateResult> {
  const tag = runTag(ws);
  let rowStart = Date.now();
  const followUps = testsOnly ? null : followUpsCheck(ws);
  const record = testsOnly ? null : recordRepoCheck(ws);
  const checks: GateCheck[] = testsOnly
    ? []
    : [stagesCheck(ws), ...(record ? [record] : []), ...(followUps ? [followUps] : [])];
  let capacityShort = false;
  let dockerDropped = false;
  // SW-1389: read once per run, so every red row of the run that has the rerun gets it, and it counts once.
  const macRerunUsed = macLoadReruns(ws, file.stem) >= 1;
  let macRerunCounted = false;
  // After a NO_CAPACITY start, the rows that then find no container are its consequence, not a verdict.
  const NO_CONTAINER = /no running container|container not running|not run — fix the rows above/;
  // A load wait inside the row, left out of its duration_ms (SW-1101).
  let rowWaitMs = 0;
  const recordRow = (name: string, ok: boolean) => {
    // shortcut: rows run in sequence, so the time since the last row is this row's; time each row itself if rows ever run in parallel.
    const now = Date.now();
    recordEvent({
      event: "gate.row",
      workspace: path.basename(ws),
      run,
      row: name,
      row_kind: gateRowKind(name),
      duration_ms: Math.max(0, now - rowStart - rowWaitMs),
      ...(rowWaitMs > 0 && { wait_ms: rowWaitMs }),
      result: ok ? "ok" : "error",
      ...tag,
    });
    rowStart = now;
    rowWaitMs = 0;
  };
  // A start that passes adds no check, so without its own row its capacity wait would land in the next row (SW-1101).
  const startTimed = async (...args: Parameters<Deps["startService"]>) => {
    const [ws, feature, svc, composeName] = args;
    // SW-1640: an earlier worktree's containers make room first; no wait frees what this command holds.
    const fits =
      leftUp.length > 0 &&
      (await deps.startService(ws, feature, svc, composeName, true).then(
        () => true,
        async (e) => {
          if (!noRoom(e)) throw e;
          await stopLeftUp(svc);
          return false;
        },
      ));
    if (!fits) await deps.startService(...args);
    recordRow(`start ${svc}`, true);
  };
  const noRoom = (e: unknown) =>
    ["NO_CAPACITY", "OWN_SET_FULL"].includes((e as { code?: string }).code ?? "");
  // SW-1640: services with no room beside the containers this gate started, and the compose file each starts
  // from. Their rows run last, one at a time, each after the gate stops what it started before.
  const putOff = new Map<string, string | undefined>();
  const turnStops: string[] = [];
  const began = Date.now();
  /** Start *svc*, or put it off when there is no room now and the gate itself holds some; true when started. */
  const startOrPutOff = async (feature: string, svc: string, composeName?: string) => {
    const holds = started.length + leftUp.length > 0;
    try {
      await startTimed(ws, feature, svc, composeName, holds);
      return true;
    } catch (e) {
      if (!holds || !noRoom(e)) throw e;
      if (started.length + leftUp.length > 0) {
        putOff.set(svc, composeName);
        return false;
      }
      // Making room stopped all it held: from here a wait can help.
      await startTimed(ws, feature, svc, composeName);
      return true;
    }
  };
  /** Every row that took time goes through here, so each one is timed and a failed one is logged (SW-404). */
  const push = (check: GateCheck) => {
    recordRow(check.name, check.ok);
    if (!check.ok)
      currentLogger().error({ row: check.name, detail: check.detail }, "gate row failed");
    checks.push(check);
  };
  const add = (name: string, ok: boolean, detail: string) => {
    const waits = !ok && (capacityShort || dockerDropped) && NO_CONTAINER.test(detail);
    const why = dockerDropped
      ? "Docker dropped (see the row above)"
      : "waiting on capacity (see the start row)";
    // The wait is the start row's; this one only never ran (SW-981).
    push(waits ? { name, ok, detail: `not run: ${why}`, retry: true } : { name, ok, detail });
  };
  /**
   * Docker's part in a row or start that just failed, null when it had none (SW-1606): the docker CLI's own
   * error in *stderr*, which outlives a daemon already back, else `docker info` failing now.
   */
  const dockerCause = async (stderr = ""): Promise<string | null> => {
    const line = dockerDropLine(stderr);
    let cause = line && `Docker dropped this row's command: ${line}`;
    if (!cause) {
      const cmd = ["info", "--format", "{{.ServerVersion}}"];
      // A daemon that hangs is as gone as one that refuses; without a limit the gate would hang with it.
      const r = await deps.run("docker", cmd, undefined, undefined, 30_000);
      if (r.code) cause = `Docker is unreachable: ${r.stderr.trim().split("\n").at(-1)}`;
    }
    if (cause) dockerDropped = true;
    return cause;
  };
  const DOCKER_RERUN =
    "The change didn't fail: wait until `docker info` answers, then rerun `werkmeister pr open`.";
  /** The exercise and review table rows; `pr gate --tests` runs them only on a file already written (SW-1277). */
  const tableRows = (onlyIfPresent: boolean) => {
    const skipExercise = reason(file.fm["skip_exercise"]);
    const evidence = skipExercise ? null : exerciseFile(ws);
    if (skipExercise) add("exercise", true, `skipped: ${skipExercise}`);
    else if (evidence || !onlyIfPresent) {
      const evidenceProblem = evidence
        ? passTable(dropBaseline(fs.readFileSync(evidence, "utf8")))
        : "is missing";
      add(
        "exercise",
        evidenceProblem === null,
        evidence
          ? `${path.relative(ws, evidence)} ${evidenceProblem ?? "all PASS"}`
          : "no exercise.md — record the exercise checks first",
      );
    }
    const skipReview = reason(file.fm["skip_review"]);
    if (skipReview) add("review", true, `skipped: ${skipReview}`);
    else if (onlyIfPresent ? fs.existsSync(path.join(ws, "stages")) : reviewRequired(ws)) {
      const review = stageOutput(ws, ["review.md"]);
      if (!review && onlyIfPresent) return;
      const problem = review ? passTable(fs.readFileSync(review, "utf8")) : null;
      add(
        "review",
        review !== null && problem === null,
        review
          ? `${path.relative(ws, review)} ${problem ?? "all PASS"}`
          : "no review.md — run the build stage's review step first",
      );
    }
  };
  // A capacity wait gives up, or fails to restart what it released (SW-675), only with these codes.
  let released = false;
  const startFailed = async (name: string, e: unknown, prefix = "") => {
    const code = (e as { code?: string }).code ?? "";
    if (["NO_CAPACITY", "COMPOSE_UP_FAILED"].includes(code)) released = true;
    // HOST_LOAD: a setup start that waited out load or low memory is the host, not the change (SW-620).
    const capacity = ["NO_CAPACITY", "HOST_LOAD"].includes(code);
    if (capacity) capacityShort = true;
    const detail = prefix + (e instanceof Error ? e.message : String(e));
    // A second attempt that waited again is the same wait: one row (SW-981).
    if (capacity && checks.some((c) => c.name === name && c.detail === detail)) return;
    // shortcut: a start cut off by a Docker already back reads red, since the error holds no compose stderr; carry it on COMPOSE_UP_FAILED if that recurs.
    const docker = capacity || code === "MISSING_SECRETS" ? null : await dockerCause();
    push({
      name,
      ok: false,
      detail: docker ? `${detail}\n${docker}. ${DOCKER_RERUN}` : detail,
      ...((capacity || docker) && { retry: true as const }),
    });
  };
  const done = (extra: Partial<GateResult> = {}): GateResult => {
    const ok = checks.every((c) => c.ok);
    const retry = !ok && checks.every((c) => c.ok || c.retry);
    return {
      ok,
      checks,
      ...extra,
      ...(retry && { retry: true as const }),
      ...(dockerDropped && { dockerDropped: true as const }),
      ...((putOff.size > 0 || turnStops.length > 0) && { inTurns: turnStops }),
    };
  };
  // Admission prices reservations, not the host's live memory: Claude Code stops an idle background
  // gate when the Mac runs low, before any row runs, so exit 75 before starting anything (SW-620).
  const lowOnMemory = (): boolean => {
    const memory = lowMemory(deps.hostMemory);
    if (memory)
      push({
        name: "memory",
        ok: false,
        detail: `low memory: ${memory}; no container started and no row run. Retry later.`,
        retry: true,
      });
    return Boolean(memory);
  };
  // A failure ends with the host load, so a timeout under load reads as load (SW-209).
  // No wait on host load first (SW-542): the 1-min load counts the gate's own install and
  // rows and, on macOS, stalls no CPU shows; admission already priced these containers.
  const execCheck = async (
    name: string,
    container: string,
    cmd: string,
    tail: number,
    // The host's failure, not the change's: names it so the row runs once more (SW-739).
    retryIf: (r: Awaited<ReturnType<Run>>) => string | null = () => null,
    // A test row: timeouts alone under host load over the limit are the host's, so the gate exits 75 (SW-1184).
    loadAware = false,
    // A test row's time limit; `from` says where it came from, for the row's text (SW-1338).
    limit?: { s: number; from: string },
  ) => {
    touchExecMarker(ws);
    // `docker ps` lists paused containers, and exec into one fails: that is no lint/test verdict (SW-391).
    const state = await deps.run("docker", [
      "inspect",
      "-f",
      "{{.State.Paused}} {{.State.StartedAt}}",
      container,
    ]);
    const [paused, startedBefore] = state.stdout.trim().split(" ");
    if (paused === "true") {
      add(
        "containers",
        false,
        `${container} is paused: press ▶ Resume on its card, then rerun (${name} not run)`,
      );
      return { code: 1, stdout: "", stderr: "" };
    }
    // SW-1361: a test row waits on the Mac's own load, which admission read only when the container started.
    if (loadAware) {
      const { over, waitedMs } = await waitForMacLoad(deps, process.platform);
      rowWaitMs += waitedMs;
      if (over) {
        push({
          name,
          ok: false,
          detail: `not run: Mac load ${over.load.toFixed(1)} still over ${over.limit} (budget.host_load_mac) after ${waitedMs / 60_000} min: rerun`,
          retry: true,
        });
        return { code: 1, stdout: "", stderr: "" };
      }
    }
    // The container's HOME is the real one, ~/.werkmeister mounted (SW-329). Inline, not the workspace's
    // copy: docs-site doesn't mount the workspace; --no-wait: the wrapper's VM-load wait is not the gate's (SW-542, SW-1361);
    // --clean-home: a row that writes its HOME's .werkmeister fails here as in CI (SW-1177).
    // TURBO_RUN_SUMMARY: turbo writes each task's time to .turbo/runs, read into test.run events (SW-1101).
    // The container's /app, where turbo writes .turbo/runs.
    const wt = repoDir(ws, file.dir);
    // Killing the host's docker exec leaves the test running in the container, so `timeout` runs in there (SW-1338).
    const execBare = () =>
      deps.run(
        "docker",
        [
          "exec",
          "-e",
          "TURBO_RUN_SUMMARY=true",
          "-i",
          container,
          "sh",
          "-c",
          STDIN_GUARD,
          "stdin-guard",
          TEMP_HOME_SCRIPT,
          "with-temp-home",
          "--no-wait",
          "--clean-home",
          ...(limit ? ["timeout", "-k", "10", String(limit.s)] : []),
          "sh",
          "-c",
          cmd,
        ],
        undefined,
        undefined,
        limit ? (limit.s + 60) * 1000 : undefined,
      );
    // SW-1351: a test row counts the rows other gates run now, by their reservations, before it starts,
    // and holds its own while it runs; admission priced the containers, never what a row grows to.
    const need = loadAware ? rowMemory(ws, container) : 0;
    const memWait = await waitForRowMemory(container, need, deps.hostMemory, deps.sleep);
    rowWaitMs += memWait.waitedMs;
    if (memWait.short) {
      push({
        name,
        ok: false,
        detail: `not run: ${memWait.short}, after ${memWait.waitedMs / 60_000} min: rerun`,
        retry: true,
      });
      return { code: 1, stdout: "", stderr: "" };
    }
    // The first attempt runs on the reservation the wait holds (SW-1396); a rerun takes a new one.
    let held: (() => void) | null = memWait.release;
    const exec = async () => {
      const release = held ?? (need ? reserveRow(container, need) : () => {});
      held = null;
      // SW-1264: execRun hands back the output only at exit, so a long row said nothing for its whole run.
      const stopBeat = startHeartbeat(
        (ms) =>
          `still running the ${name} row in ${container}: ${elapsedText(ms)} so far; its output is saved when it ends`,
      );
      try {
        return await execBare();
      } finally {
        stopBeat();
        release();
      }
    };
    const began = Date.now();
    let attemptStart = began;
    let res = await exec();
    const lines = [`${cmd} → exit ${res.code}`];
    // 124: timeout's TERM; 137: its KILL after -k. The duration rules out the test's own 124 or an OOM kill.
    const ranOut = () =>
      limit !== undefined &&
      (res.code === 124 || res.code === 137) &&
      Date.now() - attemptStart >= limit.s * 1000;
    // A row its limit killed is not rerun: hostFailure reads 137 as the host's (SW-1338).
    const why = res.code && !ranOut() ? retryIf(res) : null;
    const firstCode = res.code;
    if (why) {
      // Only before this one retry: the gate itself never waits on load (SW-542).
      const waitStart = Date.now();
      const { note: waited } = await waitForHostLoadNow(deps, undefined, "the gate's retry");
      rowWaitMs += Date.now() - waitStart;
      // The first attempt's summaries are dropped unread: only the counted attempt's tasks are its test time.
      readTurboTasks(wt, attemptStart);
      attemptStart = Date.now();
      res = await exec();
      lines[0] = `${cmd} → exit ${res.code}, retried once after ${why}${waited ? `; ${waited}` : ""}`;
    }
    const timedOut = ranOut();
    if (timedOut && limit)
      lines[0] = `${cmd} → timed out after ${limit.s} s and was killed (${limit.from})`;
    recordTestRuns(wt, attemptStart, { workspace: path.basename(ws), run, row: name, ...tag });
    // Written on a pass too, so a fixed row never leaves its old failing log behind (SW-317).
    const log = path.join(logsDir(ws), `gate-${file.dir}-${name.replace(/\s+/g, "-")}.log`);
    let saved = `full log: ${log}`;
    try {
      fs.mkdirSync(logsDir(ws), { recursive: true });
      fs.writeFileSync(log, res.stdout + res.stderr);
    } catch (e) {
      saved = `full log not saved: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (res.code) lines.push(failedRowExcerpt(res.stdout + res.stderr, tail), saved);
    // One reading for the note and the rerun line below, so they can't disagree (SW-1249).
    const reading = res.code ? await loadReading(deps, process.platform) : null;
    // SW-1361: on macOS both, labelled; an unreadable VM no longer passes the Mac's load off as its own.
    const mac = res.code && process.platform === "darwin" ? deps.hostLoad() : null;
    if (mac)
      lines.push(
        `${loadNote(mac.load, mac.cores, "Mac")}; ${reading ? loadNote(reading.load, reading.cores, "Docker VM") : "Docker VM load unreadable"}`,
      );
    else if (res.code) {
      const { load, cores } = reading ?? deps.hostLoad();
      lines.push(loadNote(load, cores));
    }
    const docker = res.code ? await dockerCause(res.stderr) : null;
    // SW-1576: killed again on its retry, a rerun won't help, even when its container went down with it.
    // Not when Docker dropped: a daemon going down kills its containers' rows too (SW-1606).
    const killedFirst =
      why &&
      firstCode === 137 &&
      res.code !== 0 &&
      !timedOut &&
      !docker &&
      !stopSince(container, began, startedBefore);
    const killedTwice = killedFirst && res.code === 137;
    const gone =
      res.code && !killedTwice ? await stoppedUnder(container, began, startedBefore) : null;
    // SW-1581: or its retry found the container down, and werkmeister recorded no stop.
    if (killedTwice || (killedFirst && gone?.down)) {
      // Before the load note, which stays last (SW-209).
      lines.splice(
        -1,
        0,
        killedTwice
          ? `killed twice (exit 137), probably out of memory: check ${container}'s memory limit`
          : `killed (exit 137), then ${container} was down for the retry and werkmeister recorded no stop: ` +
              "probably out of memory, or something outside werkmeister stopped it. Check its memory limit",
      );
      killedIn.add(container);
      add(name, false, lines.join("\n"));
    } else if (docker) {
      // `gone` still says who stopped or restarted the container, when Docker is back to tell.
      lines.push(`${docker}. ${gone?.note ?? DOCKER_RERUN}`);
      push({ name, ok: false, detail: lines.join("\n"), retry: true });
    } else if (
      gone?.down &&
      killedIn.has(container) &&
      !stopSince(container, began, startedBefore)
    ) {
      // The killed row took it down: "rerun" here would contradict that row (SW-1581).
      lines.splice(-1, 0, `${container} went down in the killed row above`);
      add(name, false, lines.join("\n"));
    } else if (gone) {
      // Its container stopped under it: not the change's verdict, so the gate exits 75 (SW-998), and the
      // rows it leaves unrun are its consequence, as after a NO_CAPACITY start.
      capacityShort = true;
      lines.push(gone.note);
      push({ name, ok: false, detail: lines.join("\n"), retry: true });
    } else {
      const { load, limit } =
        reading && loadAware && !timedOut && loadOnlyFailure(res.stdout + res.stderr)
          ? { load: reading.load[0], limit: hostLoadLimit(reading.cores) }
          : { load: 0, limit: 0 };
      // SW-1361: any red row under Mac load, not only timeouts: timing asserts (`waited_s 302`) broke there too.
      const macOver = mac && loadAware && !timedOut ? macLoadOver(process.platform, mac) : null;
      // SW-1389: one Mac-load rerun per PR file until a pass, so a real failure on a busy Mac shows red.
      if (macOver && macRerunUsed) {
        lines.splice(
          -1,
          0,
          `failed under Mac load ${macOver.load.toFixed(1)} (over ${macOver.limit}, budget.host_load_mac): not rerun, this PR file had its Mac-load rerun`,
        );
        add(name, false, lines.join("\n"));
      } else if (macOver) {
        if (!macRerunCounted) macLoadReruns(ws, file.stem, "count");
        macRerunCounted = true;
        lines.splice(
          -1,
          0,
          `failed under Mac load ${macOver.load.toFixed(1)} (over ${macOver.limit}, budget.host_load_mac): rerun`,
        );
        push({ name, ok: false, detail: lines.join("\n"), retry: true });
      } else if (limit && load > limit) {
        // Before the load note, which stays last (SW-209).
        lines.splice(-1, 0, `failed under host load ${load.toFixed(1)} (over ${limit}): rerun`);
        push({ name, ok: false, detail: lines.join("\n"), retry: true });
      } else add(name, res.code === 0, lines.join("\n"));
    }
    return res;
  };
  /** Containers a row was killed in, probably out of memory. */
  const killedIn = new Set<string>();
  /**
   * Werkmeister's stop record, unless it is from before the row *began* and before its container last started:
   * an earlier stop, which a restart leaves. One in between is under way: it takes containers down in turn, each
   * with Docker's 10 s grace, so it can reach the row's after the row began (SW-1581). Five minutes back at most:
   * a stop that failed leaves its record beside a container still up. Nor one that names other containers only.
   */
  const stopSince = (container: string, began: number, startedBefore: string | undefined) => {
    const stop = readLastStop(ws);
    if (stop?.containers && !stop.containers.includes(container)) return null;
    const started = Date.parse(startedBefore ?? "") || began;
    const since = Math.min(began, Math.max(started, began - 5 * 60_000));
    return stop && Date.parse(stop.at) >= since ? stop : null;
  };
  /**
   * Who stopped *container* during a row that *began* then, from werkmeister's stop record; null while it runs.
   * *down*: it is still stopped, not restarted.
   */
  const stoppedUnder = async (
    container: string,
    began: number,
    startedBefore: string | undefined,
  ): Promise<{ down: boolean; note: string } | null> => {
    const state = await deps.run("docker", [
      "inspect",
      "-f",
      "{{.State.Status}} {{.State.StartedAt}}",
      container,
    ]);
    const [status, startedAt] = state.code ? [] : state.stdout.trim().split(" ");
    // SW-1435: Docker's restart policy or a recreate brings it back `running`, and the exec is lost with it.
    // Compared with the row's own pre-exec read, not `began`: the Docker VM's clock is not the host's.
    if (status === "running" && startedBefore && startedAt && startedAt !== startedBefore)
      return {
        down: false,
        note:
          `${container} restarted while this row ran: at ${startedAt}, by Docker's restart policy or a recreate ` +
          "(werkmeister starts no container during the rows). The change didn't fail: rerun `werkmeister pr open`.",
      };
    if (!["exited", "dead"].includes(status ?? "")) return null;
    const last = stopSince(container, began, startedBefore);
    return {
      down: true,
      note:
        `${container} stopped while this row ran: ` +
        (last
          ? `werkmeister stopped it at ${last.at} (${last.why})`
          : "werkmeister recorded no stop (Docker or something else outside werkmeister did)") +
        ". The change didn't fail: rerun `werkmeister pr open`.",
    };
  };

  const dir = repoDir(ws, file.dir);
  const base = String(file.fm["base"] ?? "main");
  const cfg = loadConfigFile(ws, null);
  const feature = String(cfg["feature"] ?? readEnv(ws, "FEATURE")).trim();
  if (!testsOnly) {
    const manual: TableRow[] = [];
    const table = passTable(file.body, manual);
    add(
      "acceptance",
      table === null,
      table
        ? `PR file ${table}`
        : `all PASS${manual.length ? `; MANUAL, for the reviewer: ${manual.map((r) => cellsOf(r.row)[0]).join("; ")}` : ""}`,
    );
    add("approved", statusOf(file) === "approved", `status: ${statusOf(file)}`);
    add("repo", ...(await repoCheck(ws, repoDir(ws, file.dir), file, deps)));
    const wsCfg = loadConfigFile(ws, null);
    if (groupOf(wsCfg).length) {
      add("merge", true, await mergeCheck(dir, file, deps));
      add("group", true, await groupCheck(ws, wsCfg, file, deps));
    }
    // exercise.md is a file read too, so a malformed table fails before the tests (SW-286).
    tableRows(false);
    const branch = String(file.fm["branch"] ?? "") || "HEAD";
    const push = await pushCheck(dir, branch, deps);
    add("push", push.ok, push.detail);
    // SW-669: a stale origin/<base> hides a conflict until the PR is open; rebasing before the first push needs no force-push.
    // A fixture whose origin is not local never reaches it (SW-381): count against the ref it has.
    const fetched = push.skipped
      ? { code: 0, stdout: "", stderr: "" }
      : await fetchBase(dir, base, deps);
    const behind = fetched.code
      ? fetched
      : await deps.run("git", ["-C", dir, "rev-list", "--count", `HEAD..origin/${base}`]);
    const count = Number(behind.stdout.trim() || 0);
    const commits = `${count} commit${count === 1 ? "" : "s"} behind origin/${base}`;
    // A pushed branch can't be rebased without a force-push, so it never blocks a rerun or an open PR.
    const pushed =
      count > 0 &&
      branch !== "HEAD" &&
      (
        await deps.run("git", [
          "-C",
          dir,
          "rev-parse",
          "--verify",
          "-q",
          `refs/remotes/origin/${branch}`,
        ])
      ).code === 0;
    // SW-191: base commits in files this branch touches made a spec or test route stale mid-run. Warns only.
    const names = async (range: string) => {
      const r = await deps.run("git", ["-C", dir, "diff", "--name-only", range]);
      return r.code ? [] : r.stdout.split("\n").filter(Boolean);
    };
    const theirs = count > 0 ? new Set(await names(`HEAD...origin/${base}`)) : new Set<string>();
    const overlap = theirs.size
      ? (await names(`origin/${base}...HEAD`)).filter((f) => theirs.has(f))
      : [];
    const changedToo = overlap.length
      ? `; origin/${base} also changed ${overlap.join(", ")} — `
      : "";
    const also =
      changedToo &&
      `${changedToo}rebase onto origin/${base}, recheck the spec and tests that name them, rerun`;
    const status = await deps.run("git", ["-C", dir, "status", "--porcelain"]);
    // SW-857: unpushed, so a rebase needs no force-push; the rows below then test the rebased HEAD.
    // Only this workspace's own checked-out branch, and only when nothing above already failed the gate.
    const canRebase =
      behind.code === 0 &&
      count > 0 &&
      !pushed &&
      status.code === 0 &&
      !status.stdout.trim() &&
      checks.every((c) => c.ok) &&
      branch !== "HEAD" &&
      file.dir === path.basename(file.dir) &&
      (await deps.run("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim() ===
        branch;
    // SW-1415: `pr gate` asks whether `pr open`'s rebase would apply, moving no ref, index or file.
    // shortcut: merge-tree checks the final trees, not each replayed commit; a middle-commit conflict then fails at `pr open`'s rebase, which aborts safely.
    const clean =
      !rebase &&
      canRebase &&
      (
        await deps.run("git", [
          "-C",
          dir,
          "merge-tree",
          "--write-tree",
          "--no-messages",
          `origin/${base}`,
          "HEAD",
        ])
      ).code === 0;
    // Before the rebase: a rerun after a kill finds the branch up to date and would skip the regenerate (SW-1279).
    if (rebase && canRebase && lowOnMemory()) return done();
    let unmerged: string[] = [];
    let rebased: Awaited<ReturnType<Run>> | null = null;
    if (rebase && canRebase) {
      // The copy has no origin/ refs.
      const onto = await deps.run("git", ["-C", dir, "rev-parse", `origin/${base}`]);
      // SW-1586: in a copy, since `rebase --abort` here would erase an edit made since the status check above.
      rebased = await inWorktreeCopy(ws, dir, undefined, deps, async ({ tryGit, land }) => {
        const r = await tryGit("rebase", "-q", "--no-update-refs", onto.stdout.trim());
        if (r.code)
          unmerged = (await tryGit("diff", "--name-only", "--diff-filter=U")).stdout
            .split("\n")
            .filter(Boolean);
        else await land("the rebase ran");
        return r;
      }).catch((e: Error) => ({ code: 1, stdout: "", stderr: e.message }));
    }
    // SW-987: a clean rebase line-merges a generated file both sides changed and can leave it stale.
    const attrs =
      (rebased?.code === 0 || clean) && overlap.length
        ? await deps.run("git", ["-C", dir, "check-attr", "linguist-generated", "--", ...overlap])
        : null;
    const generated = attrs?.code
      ? []
      : (attrs?.stdout ?? "")
          .split("\n")
          .map((l) => /^(.*): linguist-generated: (?:set|true)$/.exec(l)?.[1])
          .filter((f): f is string => Boolean(f));
    // SW-1279: a lockfile is linguist-generated too, but `regenerate:` does not write it.
    const regen =
      generated.length && !generated.some((f) => LOCKFILES.test(f))
        ? regenerateEntry(file.dir, deps)
        : undefined;
    let regenerated = "";
    let notRegenerated = "";
    let undone = "";
    if (regen && rebased) {
      const container = containerOf(feature, regen[0]);
      let up = false;
      const at = async (ref: string) =>
        (await deps.run("git", ["-C", dir, "rev-parse", ref])).stdout.trim();
      const [rebasedTo, before] = [await at("HEAD"), await at("ORIG_HEAD")];
      try {
        const ps = await deps.run("docker", ["ps", "--format", "{{.Names}}\t{{.State}}"]);
        touchExecMarker(ws);
        // Up or not: its setup one-shot reinstalls for the rebased lockfile before the build runs.
        await startTimed(ws, feature, regen[0]);
        up = true;
        if (!ps.stdout.split("\n").some((l) => l.split("\t")[0] === container))
          started.push(container);
        const files = await regenerateRebased(ws, dir, `origin/${base}`, container, regen, deps);
        regenerated = `; both sides changed generated ${generated.join(", ")}: ran ${regen[0]}'s regenerate:, ${files.length ? `amended ${files.join(", ")} into the commit that last touched each` : "no diff"}`;
      } catch (e) {
        // A rerun on the rebased branch would find it up to date and skip this, so a failure that may pass
        // later undoes the rebase. --keep: an edit made during the wait survives. A commit made meanwhile stays.
        if (
          (!up || e instanceof RegenerateDropped) &&
          (await at("HEAD")) === rebasedTo &&
          (await deps.run("git", ["-C", dir, "reset", "-q", "--keep", before])).code === 0
        )
          undone = up
            ? `the regenerate of ${generated.join(", ")} did not finish`
            : `${regen[0]} did not start to regenerate ${generated.join(", ")}`;
        if (undone) await startFailed(`${up ? "regenerate" : "start"} ${regen[0]}`, e);
        else
          notRegenerated = `. \`pr open\` could not regenerate it: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    const current = !generated.length || Boolean(regenerated) || Boolean(clean && regen);
    let conflict = "";
    if (rebased?.code)
      conflict =
        `${commits}; auto-rebase onto origin/${base} ` +
        (unmerged.length
          ? `conflicts in ${unmerged.join(", ")}`
          : `failed: ${(rebased.stderr || rebased.stdout).trim()}`) +
        ` — aborted, branch unchanged.${unmerged.length ? `\n${handRebaseSteps(repoRel(ws, file.dir), base)}\nThen rerun the tests and the gate.` : ""}`;
    add(
      "base",
      behind.code === 0 && (count === 0 || pushed || ((rebased?.code === 0 || clean) && current)),
      behind.code
        ? `cannot check against origin/${base}: ${(behind.stderr || behind.stdout).trim()}`
        : pushed
          ? `${commits}; ${branch} is already pushed, so \`pr watch\` flags a conflict; after a rebase \`werkmeister pr push\` force-pushes it with a lease (rule 5)${also}`
          : undone
            ? `${commits}; not run — fix the rows above first: ${undone}, so the rebase was undone`
            : !current
              ? `${rebased ? `rebased onto origin/${base} (was ${commits})` : `${commits} — \`git -C ${repoRel(ws, file.dir)} rebase --no-update-refs origin/${base}\``}; both sides changed generated ${generated.join(", ")}: regenerate it with the repo's generator (\`.werkmeister/werkmeister-context.md\` names it), amend it into its ticket's commit, then rerun (rule 5)${notRegenerated}`
              : rebased?.code === 0
                ? `rebased onto origin/${base} (was ${commits})${regenerated}; the rows below check the rebased branch${changedToo && `${changedToo}recheck the spec and tests that name them`}${relocked(theirs, base)}`
                : clean
                  ? `${commits}; it rebases with no conflict, so \`werkmeister pr open\` rebases it${regen ? `, regenerates ${generated.join(", ")}` : ""} and reruns the tests on the result; the tests below run on HEAD as is${changedToo && `${changedToo}recheck the spec and tests that name them`}`
                  : conflict ||
                    (count
                      ? `${commits} — \`git -C ${repoRel(ws, file.dir)} rebase --no-update-refs origin/${base}\` (keeps one commit per ticket), rerun the tests, then rerun; \`werkmeister pr open\` does this rebase by itself when it applies cleanly${also}${canRebase && !rebase ? `\n${handRebaseSteps(repoRel(ws, file.dir), base)}` : ""}`
                      : `up to date with origin/${base}`),
    );
    if (behind.code === 0) {
      const merges = await mergesFromBase(dir, base, deps.run);
      add(
        "merges",
        merges === 0,
        merges === null
          ? `cannot count merge commits in origin/${base}..HEAD`
          : merges
            ? `${merges} merge commit${merges === 1 ? "" : "s"} in origin/${base}..HEAD — a rebase merge queue replays only non-merge commits, so a conflict a merge resolved comes back. ` +
              `Rebase instead: \`git -C ${repoRel(ws, file.dir)} rebase --no-update-refs origin/${base}\` (rule 5), rerun the tests, then rerun`
            : "no merge commits",
      );
    }
    add(
      "clean",
      status.code === 0 && status.stdout.trim() === "",
      status.code
        ? status.stderr.trim()
        : status.stdout.trim()
          ? `uncommitted:\n${status.stdout.trimEnd()}`
          : "clean",
    );
    // These rows take seconds; lint and the tests can take ten minutes cold (SW-150, SW-364).
    if (checks.some((c) => !c.ok)) {
      add("tests", false, "not run — fix the rows above first");
      return { ...done(), ok: false };
    }
  }
  if (testsOnly) await warnBehindBase(ws, file, dir, base, deps);
  // SW-1459: an unfolded fixup fails the revert row after ten minutes of tests, with the wrong advice.
  const folds = await countFolds(dir, `origin/${base}`, deps);
  if (folds) {
    add("fixups", false, FOLD_ADVICE(folds));
    add("tests", false, "not run — fix the rows above first");
    return { ...done(), ok: false };
  }

  // Outside the block above, so `pr gate --tests` in the stage that commits catches it (SW-1139).
  if (groupOf(loadConfigFile(ws, null)).length)
    add("revert", ...(await revertAloneCheck(dir, base, deps)));
  // SW-1397: a table check stops the rows, as in the full gate (pr-rules rule 3); the revert row does not.
  if (testsOnly) {
    tableRows(true);
    if (checks.some((c) => !c.ok && (c.name === "exercise" || c.name === "review"))) {
      add("tests", false, "not run — fix the rows above first");
      return { ...done(), ok: false };
    }
  }

  // The shared registry holds main's fragment; a branch that renames packages
  // must be tested with its own `test:` filters and path mappings (SW-25).
  let services = deps.services;
  let archetypes = deps.archetypes;
  let repo = deps.repos[file.dir] ?? {};
  let own: MergedRegistry | null = null;
  try {
    own = deps.branchRegistry(file.dir, dir);
    if (own) {
      services = own.services;
      archetypes = own.archetypes as ArchetypeRegistry;
      repo = own.repos[file.dir] ?? {};
    }
  } catch (e) {
    add("registry", false, `branch fragment: ${e instanceof Error ? e.message : String(e)}`);
  }

  const local = new Set(
    String(cfg["services"] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const ps = async () =>
    (await deps.run("docker", ["ps", "--format", "{{.Names}}\t{{.State}}"])).stdout
      .split("\n")
      .map((l) => l.trim().split("\t"))
      .filter(([name]) => name);
  const listed = await ps();
  // `docker ps` lists paused containers too: they stay in `running` (their ports are held) but are no ✓ (SW-391).
  const running = new Set(listed.map(([name]) => name));
  const upBefore = new Set([...running].filter((c) => !leftUp.includes(c)));
  const paused = new Set(listed.filter(([, state]) => state === "paused").map(([name]) => name));
  // SW-1070: a start that waited for capacity stops the containers read above while it waits (SW-675),
  // and they stay stopped when it gives up; a row run in one fails and blames an outside stop.
  const dropStopped = async () => {
    if (!released) return;
    const now = new Set((await ps()).map(([name]) => name));
    for (const c of [...running]) if (!now.has(c)) running.delete(c);
  };
  // compose.yml is rendered from the machine registry, which can still carry ids the
  // branch has renamed (SW-87); containers and on-demand starts use its ids.
  const machineRepo = deps.repos[file.dir] ?? {};
  const rendered = (machineRepo["services"] ?? []) as string[];
  const containerFor = (svc: string): string | null => {
    const own = containerOf(feature, svc);
    if (running.has(own)) return own;
    // Every container of a repo mounts the same worktree at /app with its node_modules.
    const sibling = [...((repo["services"] ?? []) as string[]), ...rendered]
      .map((s) => containerOf(feature, s))
      .find((c) => running.has(c));
    return sibling ?? null;
  };
  /** *svc*'s container is up by this gate's own start, with what compose started beside it (a database). */
  const startedHere = async (svc: string) => {
    const [own, ...beside] = serviceStarts(ws, svc).map((s) => containerOf(feature, s));
    running.add(own);
    const now = beside.length ? (await ps()).map(([name]) => name) : [];
    for (const c of [own, ...beside.filter((b) => now.includes(b) && !upBefore.has(b))])
      if (!started.includes(c)) started.push(c);
  };
  /** Stop *containers*, all of them this command's own starts, to make room for *svc* (SW-1640). */
  const stopForRoom = async (containers: string[], svc: string) => {
    const now = new Set((await ps()).map(([name]) => name));
    const mine = [...new Set(containers)].filter((c) => now.has(c));
    if (!mine.length) return;
    turnStops.push(...mine);
    recordGateStop(ws, turnStops, began);
    const stop = await deps.run("docker", ["stop", ...mine]);
    const list = mine.join(", ");
    add(
      "containers",
      true,
      stop.code
        ? `could not stop ${list} to make room for ${svc} — ${stop.stderr.trim()}`
        : `stopped ${list} to make room for ${svc}`,
    );
    if (stop.code) return;
    for (const held of [started, leftUp])
      held.splice(0, held.length, ...held.filter((c) => !mine.includes(c)));
    for (const c of mine) running.delete(c);
  };
  /** Stop what earlier worktrees' gates left up, but not what this repo's own rows use. */
  const stopLeftUp = async (svc: string) => {
    const used = [...((repo["services"] ?? []) as string[]), ...rendered]
      .flatMap((s) => serviceStarts(ws, s))
      .map((s) => containerOf(feature, s));
    await stopForRoom(
      leftUp.filter((c) => !used.includes(c)),
      svc,
    );
  };

  // Fails before any test runs: a start that hits a bound port fails ten minutes late otherwise (SW-173).
  const portsFree = async (svcs: string[]): Promise<boolean> => {
    const clash = svcs.length ? await deps.portHolders(ws, feature, svcs) : [];
    if (!clash.length) return true;
    add(
      "ports",
      false,
      `${clash.map((c) => `port ${c.port} held by ${c.holder}`).join("; ")} — free them, then rerun`,
    );
    add("tests", false, "not run — a port this workspace starts on is taken");
    return false;
  };

  // One merge-base per gate for the diff and both base-file lookups, so a fix to it reaches all three (SW-724).
  let mergeBase: ReturnType<Run> | undefined;
  const mergeBaseOnce = () =>
    (mergeBase ??= deps.run("git", ["-C", dir, "merge-base", `origin/${base}`, "HEAD"]));
  /** *rel*'s text at the merge-base with origin/<base>, or null when it has none or git fails. */
  const baseText = async (rel: string): Promise<string | null> => {
    const mb = await mergeBaseOnce();
    if (mb.code) return null;
    const show = await deps.run("git", ["-C", dir, "show", `${mb.stdout.trim()}:${rel}`]);
    return show.code ? null : show.stdout;
  };
  const diff = testsOnly
    ? await uncommittedDiff(dir, await mergeBaseOnce(), deps)
    : await deps.run("git", ["-C", dir, "diff", "--name-only", `origin/${base}...HEAD`]);
  if (diff.code !== 0) {
    add("tests", false, `cannot diff against origin/${base}: ${diff.stderr.trim()}`);
  }
  const diffed = diff.code === 0 ? diff.stdout.split("\n").filter(Boolean) : [];
  if (testsOnly && diffed.length) push(await testsPushRow(dir, file, deps));
  // The repo's own fragment maps to what its rendered entries change, not to every service (SW-573).
  // Against the diff's own base, not the machine registry, which `registry --from` may have synced from this branch.
  const baseRegistry = async (): Promise<MergedRegistry | null> => {
    const text = await baseText(FRAGMENT_REL);
    if (text === null) return null;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gate-base-"));
    try {
      fs.mkdirSync(path.dirname(path.join(tmp, FRAGMENT_REL)));
      fs.writeFileSync(path.join(tmp, FRAGMENT_REL), text);
      return deps.branchRegistry(file.dir, tmp);
    } catch {
      return null;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };
  const before =
    own && diffed.includes(FRAGMENT_REL) && mappingFor(FRAGMENT_REL, repo) === undefined
      ? await baseRegistry()
      : null;
  // No base fragment (new, or unreadable): the file stays unmapped and every service runs.
  const fragment = own && before ? fragmentTouched(file.dir, diffed, own, before) : null;
  // The lockfile maps to the importers its diff changes, not to every service (SW-696).
  // Against the worktree's copy: the gate's containers bind-mount the worktree, not HEAD.
  const lockChange = async () => {
    const text = await baseText(LOCKFILE);
    if (text === null) return null;
    try {
      return lockfileTouched(text, fs.readFileSync(path.join(dir, LOCKFILE), "utf8"));
    } catch {
      return null;
    }
  };
  // No base lockfile, or either side unreadable: the file stays unmapped and every service runs.
  const lock =
    diffed.includes(LOCKFILE) && mappingFor(LOCKFILE, repo) === undefined
      ? await lockChange()
      : null;
  const files = diffed.filter(
    (f) => !(fragment && f === FRAGMENT_REL) && !(lock && f === LOCKFILE),
  );
  // An importer maps like a file under it, so the root importer `.` touches every service.
  const importerFile = (i: string) => path.posix.join(i, "package.json");
  const lockImporters = lock && !lock.all ? lock.importers : [];
  const lockServices = mapTouched(lockImporters.map(importerFile), repo);
  // Named like an unmapped file (SW-563), so the importer gets mapped rather than every service started again.
  const lockUnmapped = lockImporters.filter((i) => mappingFor(importerFile(i), repo) === undefined);
  const touched =
    fragment?.all || lock?.all
      ? [...((repo["services"] ?? []) as string[])].sort()
      : [
          ...new Set([...mapTouched(files, repo), ...(fragment?.services ?? []), ...lockServices]),
        ].sort();
  const skips = { ...((file.fm["skip_tests"] ?? {}) as Record<string, unknown>) };
  if (fragment)
    add(
      "tests",
      true,
      fragment.all
        ? `every service: ${FRAGMENT_REL} changes ${fragment.all}`
        : `fragment: ${FRAGMENT_REL} changes ${fragment.services.join(", ") || "no service entry"}`,
    );
  if (lock)
    add(
      "tests",
      true,
      lock.all
        ? `every service: ${LOCKFILE} changes ${lock.all}`
        : lockUnmapped.length
          ? `every service: ${LOCKFILE} changes importer ${lockUnmapped.join(", ")}, which no path_mappings or no_service_paths entry covers`
          : `lockfile: ${LOCKFILE} changes importers ${lock.importers.join(", ") || "none"} → ${lockServices.join(", ") || "no service"}`,
    );
  const unmapped = unmappedFiles(files, repo);
  const unmappedList = `${unmapped.slice(0, 5).join(", ")}${unmapped.length > 5 ? ", …" : ""}`;
  // Nothing touched yet unmapped files: the repo has no services to map to
  // (no `repos:` entry), so zero tests would run unannounced (SW-278).
  if (unmapped.length && !touched.length) {
    const why = reason(skips["tests"]);
    const docsOnly = !why && (await inStandardsTree(dir, unmapped, deps));
    add(
      "tests",
      Boolean(why) || docsOnly,
      why
        ? `skipped: ${why}`
        : docsOnly
          ? `docs only: ${file.dir} is a worktree of the standards tree, no tests to run`
          : `no service maps to ${unmappedList} — ` +
            `add a \`repos: { ${file.dir}: { services, path_mappings } }\` registry entry, or \`skip_tests: { tests: <reason> }\``,
    );
  } else if (unmapped.length) {
    // Name what made every service run, so the next such folder gets mapped, not started (SW-563).
    add(
      "tests",
      true,
      `every service: no path_mappings or no_service_paths entry for ${unmappedList}`,
    );
  }
  // Name what the diff left out, so a short gate isn't read as a skipped one (SW-450).
  const rest = touched.length
    ? ((repo["services"] ?? []) as string[]).filter((s) => !touched.includes(s))
    : [];
  if (rest.length) add("tests", true, `not touched, not run: ${rest.join(", ")}`);

  // SW-1197: the key a passing run records, and `pr open` matches before it runs any lint or test row.
  const commands = [
    `lint: ${repo["lint"] ?? ""}`,
    ...touched.map((s) => {
      const why = reason(skips[s]);
      const none = serviceNoTests(services[s]);
      const cmd = serviceTestCommand(s, services[s], archetypes) ?? "";
      return `${s}: ${why ? `skipped: ${why}` : none ? `no tests: ${none}` : cmd}`;
    }),
  ];
  const rev = async (ref: string) => {
    const r = await deps.run("git", ["-C", dir, "rev-parse", "--verify", "-q", ref]);
    return r.code ? "" : r.stdout.trim();
  };
  const tree = await treeOrNone(dir, deps);
  const baseSha = await rev(`origin/${base}`);
  if (tree && baseSha) {
    const key = {
      tree,
      base,
      base_sha: baseSha,
      commands,
      commands_sha256: commandsSha(commands),
    };
    pass.key = key;
    const note = (detail: string) => add("tests", true, detail);
    const was = reuse
      ? await pastVersionBumps(readGatePass(ws, file.dir), key, dir, deps, note)
      : null;
    const stale = !was
      ? null
      : was.base !== base || was.base_sha !== baseSha
        ? `origin/${base} moved`
        : was.tree !== tree
          ? "the files changed"
          : was.commands_sha256 !== key.commands_sha256
            ? "test commands changed"
            : null;
    if (was && !stale) {
      pass.reused = true;
      add(
        "tests",
        true,
        `reused the passing gate from ${was.at} (${was.by}): same files (tree ${tree.slice(0, 12)}), origin/${base} ${baseSha.slice(0, 12)}, same lint and test commands; ${path.relative(ws, gatePassPath(ws, file.dir))}`,
      );
    } else if (stale) add("tests", true, `rerunning — ${stale} since the recorded pass`);
  }
  const reused = Boolean(pass.reused);
  // SW-1626: the rows that passed in a run that ended `retry later` don't run again on the same key.
  if (pass.key && !reused) {
    const { key } = pass;
    const was = await pastVersionBumps(readGateRows(ws, file.dir), key, dir, deps, () => {});
    const same = (["tree", "base", "base_sha", "commands_sha256"] as const).every(
      (k) => was?.[k] === key[k],
    );
    pass.kept = was && same ? was.rows : {};
    const from = (at: string) =>
      `passed in the gate run of ${at}, which ended \`retry later\`: same files, base and commands`;
    for (const [row, at] of Object.entries(pass.kept)) {
      if (row === "lint") {
        repo = { ...repo, lint: undefined };
        add(row, true, `skipped: ${from(at)}`);
        continue;
      }
      const svc = row.slice("test ".length);
      // Its baseline row needs its container up, and may never have passed.
      const served = local.has(svc) && ["api", "web"].includes(services[svc]?.["type"] ?? "");
      if (served && !testsOnly) continue;
      if (!reason(skips[svc])) skips[svc] = `its test ${from(at)}`;
    }
  }

  const releaseRuns =
    repo["ship"] === "tag" && Boolean(repo["release_check"]) && !reason(file.fm["skip_release"]);

  // A branch id maps to the compose id that owns the same path.
  const toRendered = (s: string): string | undefined => {
    if (rendered.includes(s)) return s;
    // The service's own path first: a repo: block's paths (SW-450) come earlier in path_mappings, and the
    // machine registry may not know them (SW-498).
    const ownPath = String(services[s]?.["path"] ?? "").replace(/^\/+|\/+$/g, "");
    // A list mapping (SW-1087) names no one owner, so only a one-service path renames.
    const paths = Object.entries(repo["path_mappings"] ?? {})
      .filter(([, name]) => name === s)
      .map(([at]) => at)
      .sort((a, b) => Number(b === ownPath) - Number(a === ownPath));
    return paths
      .map((at) => machineRepo["path_mappings"]?.[at])
      .find((id): id is string => typeof id === "string");
  };
  const repoServices = (repo["services"] ?? []) as string[];
  const repoContainer = () =>
    touched.map(containerFor).find(Boolean) ?? containerFor(repoServices[0] ?? "");
  // An earlier start failed on capacity that has since freed; this one runs the rows (SW-552).
  const clearEarlierStart = (svc: string) => {
    const earlier = checks.find((c) => c.name === `start ${svc}` && !c.ok);
    if (earlier) {
      earlier.ok = true;
      earlier.detail = `started on the second attempt (first: ${earlier.detail})`;
    }
  };
  // SW-1602: *svc*'s own failed start, unless a rerun may fix it: `add` would blame another service's capacity wait.
  const startError = (svc: string): string | null => {
    const own = `start ${toRendered(svc) ?? svc}`;
    const start = checks.find((c) => c.name === own && !c.ok && !c.retry);
    return start
      ? `not run: its container could not start: ${start.detail.split("\n")[0]} (see the start row)`
      : null;
  };
  // Running containers come from compose.yml, rendered from the machine registry; a
  // touched service whose branch settings render differently runs from compose.gate.yml (SW-118).
  let changed: string[] = [];
  if (own && !reused)
    try {
      // A skip_tests service runs no row, so its branch settings need no container either (SW-734).
      changed = deps
        .gateCompose(ws, feature, services)
        .filter((s) => touched.includes(s) && !reason(skips[s]));
    } catch (e) {
      add("containers", false, `branch compose: ${e instanceof Error ? e.message : String(e)}`);
    }
  // SW-891: an agent's gate in an autonomous workspace never starts a host-mounted service with the branch's
  // start fields. SW-854's allow rules can't stop it: they are written before the agent edits the fragment.
  // An agent's shell has CLAUDECODE; the daemon (MCP, pane) and wrappers have no TTY. A person's terminal has one.
  const refused = new Set<string>();
  // SW-627: the repo rows (format, lint, release_check) the branch rewrites, and the containers that must not run them.
  const rewritten = new Set<string>();
  const hostMounted = new Set<string>();
  const notHere = `it mounts the docker socket, the werkmeister home or a workspaces root, and this gate did not run in a person's terminal — run \`werkmeister pr gate\` yourself, in a terminal outside Claude Code`;
  if (readAutonomous(ws) && (process.env["CLAUDECODE"] || !process.stdin.isTTY)) {
    // Branch-only ids too, so a new service's `${WORKSPACE}` mounts are resolved before the check.
    const mounted = withComposeMounts({ ...services, ...deps.services }, ws, services);
    for (const svc of changed) {
      const fields = changedStartFields(deps.services, services, svc);
      if (!fields.length || !hostAccess(mounted[svc], ws)) continue;
      refused.add(svc);
      add(`start ${svc}`, false, `not started with the branch's ${fields.join(", ")}: ${notHere}`);
    }
    // SW-627: a rewritten `test:` changes no compose field, so every touched service is checked, not only `changed`.
    // A reused pass is the same files and commands a person's terminal gated, so nothing branch-supplied runs here (SW-1197).
    for (const svc of reused ? [] : touched) {
      // No skip_tests exception: a branch-rewritten `test:` is refused even for a skipped service.
      if (refused.has(svc) || !hostAccess(mounted[svc], ws)) continue;
      const branchCmd = serviceTestCommand(svc, services[svc], archetypes);
      if (branchCmd === serviceTestCommand(svc, deps.services[svc], deps.archetypes)) continue;
      refused.add(svc);
      add(`test ${svc}`, false, `not run with the branch's test: command: ${notHere}`);
    }
    for (const s of Object.keys(mounted))
      if (hostAccess(mounted[s], ws)) hostMounted.add(containerOf(feature, s));
    for (const key of ["format", "lint", "release_check"] as const)
      if (String(repo[key] ?? "") !== String(machineRepo[key] ?? "")) rewritten.add(key);
    changed = changed.filter((s) => !refused.has(s));
  }
  /** SW-627: a failed row instead of the branch's rewritten *key* in a host-mounted *container*. */
  const refuseRow = (row: string, key: string, container: string): boolean => {
    if (!rewritten.has(key) || !hostMounted.has(container)) return false;
    // Release runs under a reused pass too, and `pr gate --tests` never ran it, so only a person's `pr open` gets past.
    const msg = key === "release_check" ? notHere.replace("pr gate", "pr open") : notHere;
    add(row, false, `not run with the branch's ${key}: command: ${msg}`);
    return true;
  };

  // A refused one gets no container or row: a compose.yml start would clear its failed row (SW-891).
  const withCommand = touched.filter(
    (s) =>
      !reused &&
      !reason(skips[s]) &&
      !refused.has(s) &&
      serviceTestCommand(s, services[s], archetypes),
  );
  const covers = coveredRows(
    Object.fromEntries(
      withCommand.map((s) => [
        s,
        {
          cmd: serviceTestCommand(s, services[s], archetypes) ?? "",
          coveredBy: services[s]?.["test_covered_by"] as string | undefined,
        },
      ]),
    ),
  );
  // A local api/web service's baseline needs its own container, and a changed one starts from compose.gate.yml
  // anyway: covering either saves no start, and the changed one's branch settings would go untested (SW-808).
  for (const s of Object.keys(covers))
    if (
      changed.includes(s) ||
      (local.has(s) && ["api", "web"].includes(services[s]?.["type"] ?? ""))
    )
      delete covers[s];
  // Out of the release pick and the starts too, so a covered service's container never starts (SW-574).
  const tested = withCommand.filter((s) => !covers[s]);
  // A sibling can differ in image, toolchain and node_modules, so each test gets its own container (SW-336).
  const testedIds = [...new Set(tested.map(toRendered).filter((s): s is string => Boolean(s)))];
  // SW-1553: a service only an unmapped file reached, and whose secret this machine lacks, is skipped by name.
  const noSecret = new Map<string, string>();
  const mapped = new Set([
    ...mapTouched(
      [...files, ...lockImporters.map(importerFile)].filter((f) => mappingFor(f, repo)),
      repo,
    ),
    ...(fragment?.services ?? []),
  ]);
  const startFailedOrSkipped = async (svc: string, e: unknown) => {
    const ids = touched.filter((s) => toRendered(s) === svc);
    // A service this row covers counts too: skipping it would leave that one's change untested.
    const needed = touched.some(
      (s) => (ids.includes(s) || ids.includes(covers[s] ?? "")) && (local.has(s) || mapped.has(s)),
    );
    if ((e as { code?: string }).code !== "MISSING_SECRETS" || needed)
      return startFailed(`start ${svc}`, e);
    noSecret.set(svc, (e as Error).message.split("\n")[0]);
  };
  // False when its port is taken: the ports row is written and the gate stops.
  const startRepoContainer = async (prefer?: string): Promise<boolean> => {
    const all = [...touched.map(toRendered).filter((s): s is string => Boolean(s)), ...rendered];
    // Last resort: starting it, and the install it needs, is what skip_tests was to avoid (SW-734).
    const skipped = touched.filter((s) => reason(skips[s])).map(toRendered);
    const candidates = all.filter((s) => !skipped.includes(s) && !noSecret.has(s));
    // Lint and release are repo-wide, so any one container serves them; an
    // idle one only sleeps, where a web service would start its dev server.
    const pick =
      prefer ??
      candidates.find((s) => IDLE_SERVICE_TYPES.includes(deps.services[s]?.["type"] ?? "")) ??
      candidates[0] ??
      all[0];
    if (!pick) return true;
    if (!(await portsFree([pick]))) return false;
    touchExecMarker(ws);
    try {
      await startTimed(ws, feature, pick);
      await startedHere(pick);
      clearEarlierStart(pick);
    } catch (e) {
      await startFailedOrSkipped(pick, e);
    }
    return true;
  };

  if (lowOnMemory()) return done();

  let release: GateResult["release"];
  const runRelease = async (container: string): Promise<boolean> => {
    if (refuseRow("release", "release_check", container)) return false;
    const res = await execCheck("release", container, String(repo["release_check"]), 5);
    if (res.code === 0 && nothingToBump(res.stdout + res.stderr)) release = "none";
    return res.code === 0;
  };
  // SW-638: before any test container starts, so a missing changeset fails in seconds, not after
  // the tests. A paused container or a failed start leaves it for after the tests, as before.
  let setupRerun = false;
  if (!testsOnly && repo["ship"] === "tag" && repo["release_check"]) {
    const why = reason(file.fm["skip_release"]);
    if (why) add("release", true, `skipped: ${why}`);
    else {
      const up = [...testedIds, ...rendered].filter((s) => running.has(containerOf(feature, s)));
      // Not one compose.gate.yml recreates below: the check would see its old settings.
      const kept = up.find((s) => !changed.includes(s));
      let container: string | null = null;
      if (!up.length) {
        // A test's own container: the tests start it anyway, so a pass costs no extra one. Not one
        // that starts from compose.gate.yml below, which would then be recreated (SW-118).
        if (!(await startRepoContainer(testedIds.find((s) => !changed.includes(s)))))
          return { ...done(), ok: false };
        container = repoContainer();
      } else if (kept && !paused.has(containerOf(feature, kept))) {
        // Its setup one-shot first, so the check sees this branch's node_modules (SW-362, SW-541).
        touchExecMarker(ws);
        try {
          await startTimed(ws, feature, kept);
          setupRerun = true;
          container = containerOf(feature, kept);
        } catch {
          // Left for after the tests, whose own `up` re-runs it and reports a failure.
        }
      }
      if (container && !(await runRelease(container))) {
        add("tests", false, "not run — fix the rows above first");
        return { ...done(), ok: false };
      }
    }
  }

  if (own) {
    if (!(await portsFree(changed))) return { ...done(), ok: false };
    for (const svc of changed) {
      const container = containerOf(feature, svc);
      const wasRunning = running.has(container);
      // Before the start: a recreate that fails halfway still needs compose.yml's container back.
      if (wasRunning) recreated.push(svc);
      touchExecMarker(ws);
      try {
        // A running one is only recreated, in the room it already holds.
        if (wasRunning) await startTimed(ws, feature, svc, GATE_COMPOSE_FILE);
        else if (!(await startOrPutOff(feature, svc, GATE_COMPOSE_FILE))) continue;
        if (!wasRunning) await startedHere(svc);
      } catch (e) {
        await startFailed(`start ${svc}`, e, "with the branch's container settings: ");
      }
    }
  }

  const renamed = touched.filter((s) => toRendered(s) && toRendered(s) !== s);
  if (renamed.length)
    add(
      "registry",
      true,
      `compose.yml still names ${renamed.map((s) => `${s} as ${toRendered(s)}`).join(", ")} — ` +
        "resync the machine registry with `werkmeister registry`",
    );
  const ownStarts = testedIds.filter(
    (s) => !running.has(containerOf(feature, s)) && !putOff.has(s),
  );
  // Services whose startService call is skipped because a container is up; a recreated one was restarted
  // above, and one the release check started (SW-638) is the gate's own.
  const alreadyUp = testedIds
    .map((s) => [s, containerOf(feature, s)])
    .filter(([s, c]) => running.has(c) && !recreated.includes(s) && !started.includes(c))
    .map(([, c]) => c);
  if (!(await portsFree(ownStarts))) return { ...done(), ok: false };
  for (const svc of ownStarts) {
    touchExecMarker(ws);
    try {
      if (!(await startOrPutOff(feature, svc))) continue;
      await startedHere(svc);
      clearEarlierStart(svc);
    } catch (e) {
      await startFailedOrSkipped(svc, e);
    }
  }
  await dropStopped();

  const needsContainer =
    releaseRuns ||
    (Boolean(repo["lint"] || repo["format"]) && !reused) ||
    tested.some((s) => !toRendered(s));
  const serving = needsContainer ? repoServices.map(containerFor).find(Boolean) : null;
  // Not one this run started or recreated for the gate (SW-118): only a container left up counts.
  if (
    serving &&
    !started.includes(serving) &&
    !recreated.some((s) => containerOf(feature, s) === serving) &&
    !alreadyUp.includes(serving)
  )
    alreadyUp.push(serving);
  if (alreadyUp.length) {
    // A kept container's rows run only after its setup one-shot ran again: `up` of a running
    // service leaves it as is and re-runs the exited one-shot, whose install re-checks the
    // node_modules volume (SW-362), unless that install is current for its lockfile (SW-541).
    // An `up` above, even a failed one, already covered it.
    const kept = [...testedIds, ...repoServices].find((s) =>
      alreadyUp.includes(containerOf(feature, s)),
    );
    const upped = ownStarts.length || started.length || recreated.length;
    const frozen = alreadyUp.filter((c) => paused.has(c));
    const rerun = upped || frozen.length || setupRerun ? undefined : kept;
    if (rerun) {
      touchExecMarker(ws);
      try {
        await startTimed(ws, feature, rerun);
      } catch (e) {
        await startFailed(`start ${rerun}`, e);
      }
      await dropStopped();
    }
    const lost = alreadyUp.filter((c) => !running.has(c));
    const up = alreadyUp.filter((c) => running.has(c));
    if (lost.length)
      push({
        name: "containers",
        ok: false,
        detail: `${lost.join(", ")} stopped while a start above waited, so no row runs in it (see the start row)`,
        ...(capacityShort || dockerDropped ? { retry: true as const } : {}),
      });
    if (up.length)
      add(
        "containers",
        !frozen.length,
        frozen.length
          ? `kept (${up.join(", ")} already up; ${frozen.join(", ")} paused)`
          : `kept (${up.join(", ")} already running${rerun || setupRerun ? ", setup one-shot re-run unless current" : ""})`,
      );
  }
  if (needsContainer && !repoServices.some(containerFor) && !(await startRepoContainer()))
    return { ...done(), ok: false };

  // SW-1496: the agent runs `format:` once, but review and exercise edits after it failed lint here.
  const formatFiles = diffed.filter((f) => fs.existsSync(path.join(dir, f)));
  if (repo["format"] && !reused && formatFiles.length) {
    const container = repoContainer();
    if (!container)
      add("format", false, "no running container for this repo — run `werkmeister feature up`");
    else if (!refuseRow("format", "format", container)) {
      // Hashes, not `git status`: a file already dirty that the command rewrites again still counts.
      const hashes = () => deps.run("git", ["-C", dir, "hash-object", "--", ...formatFiles]);
      const was = await hashes();
      const quoted = formatFiles.map(shellQuote).join(" ");
      await execCheck(
        "format",
        container,
        // A function, so a `$&` or `$'` in a file name is not read as a replacement pattern.
        String(repo["format"]).replaceAll("{files}", () => quoted),
        15,
      );
      const now = await hashes();
      const row = checks[checks.length - 1];
      const after = now.stdout.split("\n");
      const rewrote =
        was.code || now.code
          ? []
          : was.stdout.split("\n").flatMap((h, i) => (h === after[i] ? [] : [formatFiles[i]]));
      if (row?.name === "format" && rewrote.length) {
        const list = rewrote.join(", ");
        if (testsOnly) {
          row.detail = `rewrote ${list}: left in the tree, commit them with the change\n${row.detail}`;
          // The rows below test the rewrite, so the pass is for its tree: a discarded rewrite reruns the gate.
          if (pass.key) pass.key.tree = await treeOrNone(dir, deps);
        } else {
          // The tree must be clean and committed here, so lint and tests on it would test the wrong commit.
          // shortcut: the row's gate.row event was already recorded ok; record rows after a post-check if the dashboard's per-row counts matter.
          row.ok = false;
          row.detail = `rewrote ${list}: amend them into the ticket's commit, then rerun\n${row.detail}`;
          add("tests", false, "not run — fix the rows above first");
          return { ...done(), ok: false };
        }
      }
    }
  }

  if (repo["lint"] && !reused) {
    const container = repoContainer();
    if (!container)
      add("lint", false, "no running container for this repo — run `werkmeister feature up`");
    else if (!refuseRow("lint", "lint", container)) {
      await execCheck("lint", container, repo["lint"], 15);
    }
  }

  const slot = Number(readEnv(ws, "WERKMEISTER_SLOT"));
  // Only a served endpoint has a baseline; the test check already proved a container ran the rest.
  const isServed = (s: string) => ["api", "web"].includes(services[s]?.["type"] ?? "");
  const probed = new Set<string>();
  /** The baseline rows not written yet; with *onlyUp*, those a turn is about to take the container from (SW-1640). */
  const baselines = async (onlyUp = false) => {
    if (testsOnly || reused) return;
    for (const svc of touched.filter((s) => local.has(s) && isServed(s) && !probed.has(s))) {
      const up = running.has(containerOf(feature, svc));
      if (onlyUp && !up) continue;
      probed.add(svc);
      const def = services[svc] ?? {};
      const why = reason(skips[svc]);
      if (why) {
        add(`baseline ${svc}`, true, `skipped: ${why}`);
        continue;
      }
      if (!up) {
        add(
          `baseline ${svc}`,
          false,
          startError(svc) ?? "container not running — run `werkmeister feature up`",
        );
        continue;
      }
      const port = getServicePort(slot, def["port_offset"] ?? 0);
      const health = healthEndpointOf(def);
      const what = health.startsWith("/")
        ? `GET http://localhost:${port}${health}`
        : `${health || "tcp"} localhost:${port}`;
      let r = await deps.probe(port, health);
      // SW-1590: a busy host or an idle page answers late once; a page that is down times out again.
      const retried = r.detail === "timeout";
      if (retried) r = await deps.probe(port, health);
      const detail = `${what} → ${r.detail}${retried ? ", retried once after timeout" : ""}`;
      // A daemon that dropped earlier in the run took this endpoint with it, back or not (SW-1606).
      if (!r.ok && (dockerDropped || (await dockerCause())))
        push({
          name: `baseline ${svc}`,
          ok: false,
          detail: `${detail}\nDocker dropped during this gate. ${DOCKER_RERUN}`,
          retry: true,
        });
      else add(`baseline ${svc}`, r.ok, detail);
    }
  };

  /** Stop what this gate started, never what was up before it, then start the put-off *svc* (SW-1640). */
  const takeTurn = async (svc: string) => {
    await baselines(true);
    await stopForRoom([...started, ...leftUp], svc);
    const composeName = putOff.get(svc);
    touchExecMarker(ws);
    try {
      await startTimed(ws, feature, svc, composeName);
      await startedHere(svc);
      clearEarlierStart(svc);
    } catch (e) {
      if (composeName)
        await startFailed(`start ${svc}`, e, "with the branch's container settings: ");
      else await startFailedOrSkipped(svc, e);
    }
    await dropStopped();
  };
  const turnOf = (svc: string) => [svc, toRendered(svc)].find((id) => id && putOff.has(id));
  const inOrder = [
    ...touched.filter((s) => !turnOf(s)),
    ...[...putOff.keys()].flatMap((id) => touched.filter((s) => turnOf(s) === id)),
  ];
  const turnsTaken = new Set<string>();

  for (const svc of reused ? [] : inOrder) {
    // A refused one's row would test compose.yml's container, not the branch's (SW-891).
    if (covers[svc] || refused.has(svc)) continue;
    const turn = turnOf(svc);
    if (turn && !turnsTaken.has(turn)) {
      turnsTaken.add(turn);
      await takeTurn(turn);
    }
    const cmd = serviceTestCommand(svc, services[svc], archetypes);
    const why = reason(skips[svc]);
    const noTests = serviceNoTests(services[svc]);
    if (noTests) {
      add(`test ${svc}`, true, `skipped: registry says no tests: ${noTests}`);
      continue;
    }
    // SW-1437: an approved skip holds whether its container is up or down, here and on the baseline row.
    if (why) {
      add(`test ${svc}`, true, `skipped: ${why}`);
      continue;
    }
    if (!cmd) {
      add(
        `test ${svc}`,
        false,
        "no test command registered — add `test:` to its registry entry, or `skip_tests: { " +
          svc +
          ": <reason> }`",
      );
      continue;
    }
    const own = toRendered(svc);
    const secret = own && noSecret.get(own);
    if (secret) {
      add(`test ${svc}`, true, `skipped: no changed file and no secret here (${secret})`);
      continue;
    }
    // Only a service compose.yml doesn't define falls back to a sibling's container.
    const container = own
      ? running.has(containerOf(feature, own))
        ? containerOf(feature, own)
        : null
      : containerFor(svc);
    if (!container) {
      add(
        `test ${svc}`,
        false,
        startError(svc) ?? "no running container for this repo — run `werkmeister feature up`",
      );
      continue;
    }
    // SW-1168: a service the branch renames or adds runs in another service's container, whose mounts the SW-627 check above never saw.
    const machineId = own ?? svc;
    if (
      hostMounted.has(container) &&
      cmd !== serviceTestCommand(machineId, deps.services[machineId], deps.archetypes)
    ) {
      add(`test ${svc}`, false, `not run with the branch's test: command: ${notHere}`);
      continue;
    }
    const set = services[svc]?.["test_timeout"];
    if (set !== undefined && !(Number.isInteger(set) && (set as number) >= 1)) {
      add(
        `test ${svc}`,
        false,
        `test_timeout: ${JSON.stringify(set)} in the registry is not a whole number of seconds ≥ 1`,
      );
      continue;
    }
    await execCheck(
      `test ${svc}`,
      container,
      cmd,
      15,
      hostFailure,
      true,
      set === undefined
        ? {
            s: DEFAULT_TEST_TIMEOUT_S,
            from: "default; set test_timeout: in the service's registry entry to change it",
          }
        : { s: set as number, from: `test_timeout: ${set} in the registry` },
    );
  }
  for (const [svc, by] of Object.entries(covers).sort()) {
    const row = checks.find((c) => c.name === `test ${by}`);
    checks.push({
      name: `test ${svc}`,
      ok: Boolean(row?.ok),
      detail: !row
        ? `covered by ${by}, which did not run`
        : row.ok
          ? `covered by ${by}${noSecret.has(toRendered(by) ?? "") ? ", which was skipped" : ""}`
          : `covered by ${by}, which failed`,
      ...(row?.retry && { retry: true as const }),
    });
  }

  if (testsOnly) return done();

  await baselines();

  // Only when no container could run it before the tests (SW-638).
  if (releaseRuns && !checks.some((c) => c.name === "release")) {
    const container = repoContainer();
    if (!container)
      add("release", false, "no running container for this repo — run `werkmeister feature up`");
    else await runRelease(container);
  }

  return done(release ? { release } : {});
}

const LOCKFILES =
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|Gemfile\.lock|poetry\.lock|uv\.lock|Cargo\.lock|go\.sum|composer\.lock)$/;

/**
 * SW-1181: the gate's own rows reinstall after its rebase (the setup one-shot re-checks the lockfile,
 * SW-362, SW-541), but a row run by hand afterwards would use the old dependencies.
 */
function relocked(theirs: Set<string>, base: string): string {
  const locks = [...theirs].filter((f) => LOCKFILES.test(f));
  return locks.length
    ? `; origin/${base} changed ${locks.join(", ")}: reinstall in the container before running a test row by hand (\`werkmeister feature up\` reruns the install)`
    : "";
}

/** Files changed since the merge-base *mb*, committed or not, plus untracked ones, as one `git diff --name-only`-shaped result. */
async function uncommittedDiff(
  dir: string,
  mb: Awaited<ReturnType<Run>>,
  deps: Deps,
): Promise<Awaited<ReturnType<Run>>> {
  if (mb.code !== 0) return mb;
  const changed = await deps.run("git", ["-C", dir, "diff", "--name-only", mb.stdout.trim()]);
  if (changed.code !== 0) return changed;
  const untracked = await deps.run("git", [
    "-C",
    dir,
    "ls-files",
    "--others",
    "--exclude-standard",
  ]);
  if (untracked.code !== 0) return untracked;
  const files = new Set([changed.stdout, untracked.stdout].join("\n").split("\n").filter(Boolean));
  return { ...changed, stdout: [...files].join("\n") };
}

// A failed test by line shape, turbo's `<pkg>:<task>: ` prefix allowed: a passing name can hold "not ok",
// × or FAIL (SW-1230, SW-1329). node:test TAP `not ok N`, its spec `✖ name`, vitest's `× name` and `FAIL  file`.
const FAILING_TEST = /^\s*(?:\S+:\s+)?(?:not ok \d+\b|[✖×] |FAIL )/m;

/** Why a failed test row is the host's doing, so the gate runs it once more; null when it may be the change's. */
function hostFailure(r: { code: number; stdout: string; stderr: string }): string | null {
  // SIGKILL: the OOM killer or a reaped container under host load (SW-739).
  if (r.code === 137) return "exit 137 (killed)";
  const out = r.stdout + r.stderr;
  // A worker blocked past vitest's fixed 60 s RPC timeout fails a run whose tests all passed (SW-744).
  const rpcTimeout = /\[vitest-worker\]: Timeout calling "/.test(out);
  const realFailure =
    FAILING_TEST.test(out) || /^\s*(?:\S+:\s+)?Test(s| Files)\s.*\bfailed\b|error TS\d+/m.test(out);
  return rpcTimeout && !realFailure ? "vitest's worker RPC timeout" : null;
}

/** A failed row's output: the failing test lines above the tail (first 20), then the last `tail` lines (SW-317). */
export function failedRowExcerpt(output: string, tail: number): string {
  const lines = output.trimEnd().split("\n");
  const failing = lines
    .slice(0, -tail)
    .filter((l) => FAILING_TEST.test(l))
    .slice(0, 20);
  return [...failing, ...lines.slice(-tail)].join("\n");
}

/**
 * SW-1184: a red test row whose failures are all timeouts: vitest's worker RPC timeout or a test's
 * own (vitest `Test timed out in`, node:test `test timed out after`), with no more failed tests than timeouts.
 */
function loadOnlyFailure(out: string): boolean {
  const timeouts = (
    out.match(/\[vitest-worker\]: Timeout calling "|timed out (?:in|after) \d+ ?ms/gi) ?? []
  ).length;
  let failedTests = 0;
  let failedFiles = 0;
  // vitest's `Tests  N failed`, node:test's `# fail N` (TAP) or `ℹ fail N` (spec), after turbo's prefix;
  // vitest's `Test Files  N failed` too: a file that fails to import has no failed test.
  for (const m of out.matchAll(
    /^\s*(?:\S+:\s+)?(?:Tests\s+(\d+) failed|[#ℹ] fail (\d+)|Test Files\s+(\d+) failed)/gm,
  )) {
    failedTests += Number(m[1] ?? m[2] ?? 0);
    failedFiles += Number(m[3] ?? 0);
  }
  return (
    timeouts > 0 && failedTests <= timeouts && failedFiles <= timeouts && !/error TS\d+/.test(out)
  );
}

export function formatGate(dir: string, g: GateResult): string[] {
  const short = g.checks.some((c) => c.name === "memory" && !c.ok) ? "low memory" : "no capacity";
  const why = g.dockerDropped ? "Docker dropped" : short;
  return [
    `${dir}: gate ${g.ok ? "passed" : g.retry ? `retry later (${why})` : "FAILED"}`,
    ...g.checks.map(
      (c) =>
        `  ${c.ok ? "✓" : c.retry ? "-" : "✗"} ${c.name}: ${c.detail.replace(/\n/g, "\n      ")}`,
    ),
  ];
}

// ---- open / status ---------------------------------------------------------

/**
 * Runs the pre-PR gate for a workspace, the same checks `werkmeister pr gate`
 * runs, without opening anything: each code worktree's lint and tests, a clean
 * worktree, a passing exercise result and the release check. It covers every
 * current PR file, or only one. Runs in-process and calls `git`, Docker and the
 * repo's own test commands; it may start a container for the tests and stops
 * it again afterwards.
 *
 * @param ws - The workspace folder's absolute path, e.g. from {@link resolveWorkspaceDir}.
 * @param only - A PR file's name without `pr-` and `.md`, or a code worktree's
 *   folder name, to gate just that one.
 * @param deps - The services it uses; leave it at its default.
 * @returns `ok`, false when any gate failed; `lines`, the report to print, one
 *   block per PR file; `gates`, the same checks as data; and `retry`, set when
 *   every failure was the machine being too busy or low on memory, so running
 *   it again later may pass.
 * @throws {@link WorkspaceError} when the workspace has no matching PR file.
 *
 * @example
 * ```ts
 * import { gatePrs, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const { ok, lines, retry } = await gatePrs(await resolveWorkspaceDir("my-workspace"));
 * console.log(lines.join("\n"));
 * if (!ok) console.log(retry ? "Machine busy: try again later" : "Gate failed");
 * ```
 */
export async function gatePrs(
  ws: string,
  only?: string,
  deps: Deps = defaultDeps(),
): Promise<{
  /** False when any PR's gate failed. */
  ok: boolean;
  /** The report to print, one gate block per PR file. */
  lines: string[];
  /** Set when every failure was a capacity wait (load or memory): rerun later; the command exits 75. */
  retry?: true;
  /** Each PR file's checks as data: every row `lines` prints. */
  gates?: {
    /** The PR file's name without `pr-` and `.md`. */
    pr: string;
    /** False when this PR file's gate failed. */
    ok: boolean;
    /** Its rows, in the order they are printed. */
    checks: GateCheck[];
  }[];
}> {
  const all = readPrFiles(ws);
  const files = selectFiles(ws, all, only, (f) => !superseded(f, all));
  const lines: string[] = [];
  const gates: { pr: string; ok: boolean; checks: GateCheck[] }[] = [];
  let ok = true;
  // Every failure a capacity wait: the command exits 75, rerun (SW-668).
  let retryOnly = true;
  const leftUp: string[] = [];
  for (const f of files) {
    const g = await runGate(ws, f, deps, { keepStarted: true, leftUp });
    ok &&= g.ok;
    if (!g.ok && !g.retry) retryOnly = false;
    lines.push(...formatGate(f.stem, g));
    gates.push({ pr: f.stem, ok: g.ok, checks: g.checks });
  }
  return { ok, lines, ...(!ok && retryOnly && { retry: true as const }), gates };
}

/** The code worktrees a `pr gate --tests` or `--revert-only` run covers: all, or the one *only* names. */
function gateDirs(ws: string, only?: string): string[] {
  const dirs = repoDirs(ws).map((d) => path.basename(d));
  if (!only) return dirs;
  if (!dirs.includes(only))
    throw new WorkspaceError(
      `No code worktree named ${only}; worktrees: ${dirs.join(", ") || "none"}`,
    );
  return [only];
}

/** `pr gate --tests`: each code worktree's lint and test rows, no PR file needed (SW-316). */
export async function gateTests(
  ws: string,
  only?: string,
  deps: Deps = defaultDeps(),
): Promise<{ ok: boolean; lines: string[]; retry?: true }> {
  const all = readPrFiles(ws);
  const dirs = gateDirs(ws, only);
  const lines: string[] = [];
  let ok = true;
  // Every failure a capacity wait: the command exits 75, rerun (SW-668).
  let retryOnly = true;
  const leftUp: string[] = [];
  for (const dir of dirs) {
    // A PR file, when one exists, supplies its base and skip_tests.
    const file = all.filter((f) => f.dir === dir && !superseded(f, all)).at(-1) ?? {
      path: "",
      dir,
      stem: dir,
      fm: { base: "main" },
      title: "",
      body: "",
    };
    const g = await runGate(ws, file, deps, { testsOnly: true, keepStarted: true, leftUp });
    ok &&= g.ok;
    if (!g.ok && !g.retry) retryOnly = false;
    lines.push(...formatGate(dir, g));
  }
  return { ok, lines, ...(!ok && retryOnly && { retry: true as const }) };
}

/**
 * `pr gate --revert-only`: each code worktree's revert-alone row and nothing else (SW-1337).
 * sw-411 learned a commit would not revert alone only after the full test run; this runs `git` alone,
 * in a throwaway worktree, so a grouped run checks each ticket's commit while it is fresh.
 */
export async function gateRevertOnly(
  ws: string,
  only?: string,
  // Not defaultDeps(): it loads the machine registry, which this git-only row never reads.
  deps: Pick<Deps, "run"> = { run: execRun },
): Promise<{ ok: boolean; lines: string[] }> {
  const dirs = gateDirs(ws, only);
  // As in runGate: only a grouped PR's commits must revert alone.
  if (!groupOf(loadConfigFile(ws, null)).length)
    return { ok: true, lines: ["not a grouped PR, nothing to check"] };
  const all = readPrFiles(ws);
  const lines: string[] = [];
  let ok = true;
  for (const dir of dirs) {
    const file = all.filter((f) => f.dir === dir && !superseded(f, all)).at(-1);
    const base = String(file?.fm["base"] ?? "main");
    const [pass, detail] = await revertAloneCheck(repoDir(ws, dir), base, deps);
    ok &&= pass;
    lines.push(...formatGate(dir, { ok: pass, checks: [{ name: "revert", ok: pass, detail }] }));
  }
  return { ok, lines };
}

/** SW-1651: a `hold:` is how the PR file records a draft, which keeps its launcher slot; for one the file didn't ask for. */
const DRAFT_HOLD = "it is a draft on GitHub";
const draftLine = (url: string) =>
  `  hold: ${DRAFT_HOLD} — once it can merge, run gh pr ready ${url} and empty \`hold:\` in the PR file`;

/** A merged PR whose worktree has since moved on to a follow-up PR file. */
function superseded(f: PrFile, all: PrFile[]): boolean {
  return (
    PAST_MERGE.has(statusOf(f)) &&
    all.some((g) => g !== f && g.dir === f.dir && !PAST_MERGE.has(statusOf(g)))
  );
}

/** *only* names a file stem or a worktree; a worktree with several files narrows them by *keep*. */
function selectFiles(
  ws: string,
  all: PrFile[],
  only: string | undefined,
  keep: (f: PrFile) => boolean,
): PrFile[] {
  let found = all;
  let files = all.filter(keep);
  if (only) {
    found = files = all.filter((f) => f.stem === only || f.dir === only);
    if (files.length > 1) files = files.filter(keep);
  }
  if (!files.length) {
    // Files exist but none qualify: name each one's status, not "write a file" (SW-199).
    if (found.length)
      throw new WorkspaceError(
        found
          .map(
            (f) =>
              `${path.basename(f.path)} is at status: ${statusOf(f)}; set status: approved to open it.`,
          )
          .join("\n"),
      );
    const where = prFileDir(ws) ?? "this workspace (no stage holds PR files)";
    const format = `format: ${prRulesPath(ws)}`;
    throw new WorkspaceError(
      only
        ? `No PR file for ${only} in ${where} (${format}).`
        : `No matching PR file in ${where}. Write pr-<worktree>[-<slug>].md there (${format}) and have the person set status: approved.`,
    );
  }
  return files;
}

/**
 * Opens a GitHub pull request for each PR file a person has set to
 * `status: approved` (or only one), the same pass `werkmeister pr open` makes.
 * Each one must pass the gate (see {@link gatePrs}) first. Runs in-process and
 * calls `git` and `gh`. It has side effects: it pushes the branch, creates the
 * PR (or reuses one already open for the branch), writes the URL into the PR
 * file, moves the issue to In Review, commits the record, and stops the
 * workspace's containers once every PR is open.
 *
 * @param ws - The workspace folder's absolute path, e.g. from {@link resolveWorkspaceDir}.
 * @param only - A PR file's name without `pr-` and `.md`, or a code worktree's
 *   folder name, to open just that one.
 * @param deps - The services it uses; leave it at its default.
 * @returns `ok`, false when any PR failed its gate or could not be pushed or
 *   opened; `lines`, the report to print, including each PR's URL; and
 *   `retry`, set when every failure was the machine being too busy or low on
 *   memory, so running it again later may pass.
 * @throws {@link WorkspaceError} when no PR file matches or none is approved.
 *
 * @example
 * ```ts
 * import { openPrs, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const { ok, lines } = await openPrs(await resolveWorkspaceDir("my-workspace"));
 * console.log(lines.join("\n"));
 * if (!ok) process.exitCode = 1;
 * ```
 */
export async function openPrs(
  ws: string,
  only?: string,
  deps: Deps = defaultDeps(),
): Promise<{
  /** False when any PR failed its gate or could not be opened. */
  ok: boolean;
  /** The report to print, per PR file. */
  lines: string[];
  /** Set when every failure was a capacity wait (load or memory): rerun later; the command exits 75. */
  retry?: true;
}> {
  const all = readPrFiles(ws);
  const files = selectFiles(ws, all, only, (f) => statusOf(f) === "approved");
  const lines: string[] = [];
  let ok = true;
  let retryOnly = true;
  const opened: string[] = [];
  for (const f of files) {
    const branch = String(f.fm["branch"] ?? "");
    // GitHub deletes a merged PR's branch; pushing the same name again recreates it (SW-98).
    const used = all.find(
      (g) =>
        g !== f &&
        g.dir === f.dir &&
        String(g.fm["branch"] ?? "") === branch &&
        ["merged", "shipped", "closed"].includes(statusOf(g)),
    );
    if (used) {
      ok = retryOnly = false;
      lines.push(
        `${f.stem}: branch ${branch} was already used by ${used.stem} (${statusOf(used)}) — cut a new one with \`werkmeister pr new ${f.dir} --slug <slug>\``,
      );
      continue;
    }
    const g = await runGate(ws, f, deps, { rebase: true, reuse: true });
    lines.push(...formatGate(f.stem, g));
    if (!g.ok) {
      ok = false;
      if (!g.retry) retryOnly = false;
      continue;
    }
    const dir = repoDir(ws, f.dir);
    const push = (await fixtureSkipsPush(dir, deps))
      ? null
      : await pushWithRetry(dir, branch, deps);
    if (!push) lines.push(`${f.stem}: push skipped (fixture)`);
    else if (push.code !== 0) {
      ok = retryOnly = false;
      lines.push(`${f.stem}: push failed — ${push.stderr.trim()}`);
      if (TRANSIENT_PUSH.test(push.stderr)) lines.push(`  ${GITHUB_HINT}`);
      const outage = await deps.githubStatus?.();
      if (outage) lines.push(`  ${outage}`);
      continue;
    }
    const existing = await deps.run(
      "gh",
      [
        "pr",
        "list",
        "--repo",
        f.fm["repo"] as string,
        "--head",
        branch,
        "--state",
        "open",
        "--json",
        "url,isDraft",
        "--jq",
        ".[0] // empty | .url, .isDraft",
      ],
      dir,
    );
    const [foundUrl = "", foundDraft] =
      existing.code === 0 ? existing.stdout.trim().split("\n") : [];
    let url = foundUrl;
    const reusedDraft = foundDraft === "true";
    // A fresh PR has no review threads yet; one already open may be held at the queue by them (SW-1458).
    const reusedPr = !!url;
    // A draft can't be merged, so a step outside the code can't be skipped by an early merge (SW-461).
    const hold = String(f.fm["hold"] ?? "").trim();
    let held = false;
    if (!url) {
      const bodyFile = path.join(
        fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-pr-")),
        "body.md",
      );
      fs.writeFileSync(bodyFile, hold ? `Don't merge until: ${hold}\n\n${f.body}` : f.body);
      const created = await deps.run(
        "gh",
        [
          "pr",
          "create",
          "--repo",
          f.fm["repo"] as string,
          "--base",
          String(f.fm["base"] ?? "main"),
          "--head",
          branch,
          "--title",
          f.title,
          "--body-file",
          bodyFile,
          ...(hold ? ["--draft"] : []),
        ],
        dir,
      );
      fs.rmSync(path.dirname(bodyFile), { recursive: true, force: true });
      held = !!hold;
      url = created.stdout.trim().split("\n").pop() ?? "";
      if (created.code !== 0 || !url.startsWith("http")) {
        ok = retryOnly = false;
        lines.push(
          `${f.stem}: gh pr create failed — ${created.stderr.trim() || created.stdout.trim()}`,
        );
        const outage = await deps.githubStatus?.();
        if (outage) lines.push(`  ${outage}`);
        continue;
      }
    }
    const session = await deps.session(ws);
    // SW-1051: the first of two racing opens flips `approved` to `open`; the other sees that and records nothing.
    const first = await withPrLock(ws, deps, async () => {
      const now = readPrFiles(ws).find((p) => p.path === f.path);
      if (now && statusOf(now) !== "approved") return false;
      writePrFields(f, {
        status: "open",
        url,
        ...(g.release && { release: g.release }),
        ...(reusedDraft && !hold && { hold: DRAFT_HOLD }),
        ...session,
        // Marks where review news starts, so a review before the first pr watch pass still wakes.
        notified_review: new Date().toISOString(),
      });
      return true;
    });
    if (!first) {
      if (first === undefined) ok = false; // busy is a wait, so retryOnly stays: exit 75
      lines.push(
        `${f.stem}: ${first === undefined ? `${PR_LOCK_BUSY}; rerun pr open` : `already opened ${url}`}`,
      );
      continue;
    }
    const prView = await deps.run("gh", ["pr", "view", url, "--json", "createdAt"], dir);
    let createdAt: string | undefined;
    try {
      createdAt = (JSON.parse(prView.stdout) as PrView).createdAt;
    } catch {
      // A failed or empty view only costs the metric (SW-779).
    }
    recordPrEvent(ws, "pr.open", url, createdAt);
    opened.push(path.relative(ws, f.path));
    lines.push(`${f.stem}: open ${url}`);
    if (reusedPr) lines.push(...(await threadLines(f, deps)).map((l) => `  ${l}`));
    if (held)
      lines.push(
        `  hold: opened as a draft — run gh pr ready ${url} and empty \`hold:\` in the PR file once: ${hold}`,
      );
    else if (reusedDraft) lines.push(draftLine(url));
    else if (hold)
      lines.push(
        `  hold: not applied, the PR was already open — run gh pr ready --undo ${url} to make it a draft`,
      );
    // Squash and rebase rewrite SHAs, so a blame-ignore entry added here would match nothing on base.
    const ignored = await deps.run("git", [
      "-C",
      dir,
      "diff",
      `origin/${String(f.fm["base"] ?? "main")}...HEAD`,
      "--",
      ".git-blame-ignore-revs",
    ]);
    if (/^\+[0-9a-f]{7,40}\b/m.test(ignored.stdout))
      lines.push(
        "  warning: this branch adds a SHA to .git-blame-ignore-revs — merge with a merge commit, not squash or rebase, and say so at the top of the PR body",
      );
    const wsCfg = loadConfigFile(ws, null);
    // A follow-up can open after the issue is Done; Done stays, the comment links the fix.
    const followUp = all.some((g) => g !== f && g.dir === f.dir);
    const moved = await eachIssue(issueRefsOf(wsCfg), (ref) =>
      withTracking(wsCfg, ref, deps, ({ tracker, statuses }) =>
        moveIssue(tracker, ref, "in_review", statuses, {
          comment: `${followUp ? "Follow-up PR" : "PR"} opened: ${url}`,
          ...(followUp ? { alwaysComment: true } : {}),
        }),
      ),
    );
    if (moved) lines.push(`  issue ${moved}`);
  }
  if (opened.length) {
    // SW-437: pr open starts no watcher; say what will wake a terminal session.
    const w = deps.prWatch();
    const events = await deps.pushedEvents?.();
    // Whether the App covers this repo is not known here, so the line names the condition.
    const covered = "(for a repo the GitHub App is installed on)";
    lines.push(
      w.installed
        ? `pr watch: scheduled (${w.where}, every 10 min; log ${w.logFile}); ${events ? `the schedule and pushed GitHub events will wake a terminal session ${covered}` : "only the schedule will wake a terminal session"}`
        : events
          ? `pr watch: pushed GitHub events will wake a terminal session ${covered}; the 10-minute schedule, the backup, is not installed. Run \`werkmeister pr watch --install\``
          : "pr watch: NOT scheduled; a failing check or a conflict will not wake a terminal session. Run `werkmeister pr watch --install`",
    );
    // SW-401: the gate and pr-open logs are the evidence behind the PR file; keep them on the record,
    // with the gate run counts (SW-778): one per PR file, and an older workspace's single `gate-runs` (SW-1001).
    // Only files that exist: `git add` fails on a pathspec that matches nothing.
    // The loose logs too: a workspace initialised before SW-1091 still writes them beside the state.
    const logs = [
      ...fs
        .readdirSync(dotDir(ws), { withFileTypes: true })
        .filter(
          (e) =>
            e.isFile() &&
            (/^gate-.*\.log$/.test(e.name) ||
              e.name === "pr-open.log" ||
              e.name.startsWith("gate-runs")),
        )
        .map((e) => path.join(".werkmeister", e.name)),
      ...(fs.existsSync(logsDir(ws)) ? fs.readdirSync(logsDir(ws), { withFileTypes: true }) : [])
        .filter((e) => e.isFile())
        .map((e) => path.join(".werkmeister", "logs", e.name)),
    ];
    const record = () => deps.commitRecord(ws, "chore: record opened PR(s)", [...opened, ...logs]);
    let rec = await record();
    // SW-1377: the record push meets the same one-off SSH failures as the code push (SW-410): retry once.
    const transient = () => !rec.ok && TRANSIENT_PUSH.test(rec.message);
    if (transient()) {
      await deps.sleep(PUSH_RETRY_MS[0]);
      rec = await record();
    }
    lines.push(
      transient()
        ? `${rec.message}\n  (retried once; close-out, werkmeister workspace close, pushes the record branch: nothing to do now)`
        : rec.message,
    );
  }
  // A failed file still needs the containers to be fixed and re-gated.
  if (ok && opened.length) lines.push(await deps.stop(ws, "`pr open`, once the PR was open"));
  return { ok, lines, ...(!ok && retryOnly && { retry: true as const }) };
}

/**
 * Checks each pull request a workspace has opened and records what changed: the
 * same pass `werkmeister pr status` makes. Runs in-process and calls `gh` for
 * each open PR, and `git` to find the release tag of a merged one. It has side
 * effects: it rewrites the workspace's PR files (merged, shipped, closed, changes
 * requested), moves the issue in its tracker, stops the workspace's containers
 * once a PR has merged, and commits and pushes the record when anything changed.
 *
 * @param ws - The workspace folder's absolute path, e.g. from {@link resolveWorkspaceDir}.
 * @param deps - The services it uses; leave it at its default.
 * @param opts - `gh: false` skips the `gh` lookups and only re-checks merged PRs for a release.
 * @returns `lines`, one status line per PR then any issue move or commit;
 * `changed`, true when a PR file was rewritten; and `views`, the `gh pr view`
 * data of each PR still open, keyed by PR file path.
 *
 * @example
 * ```ts
 * import { refreshPrStatus, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const ws = await resolveWorkspaceDir("my-workspace");
 * const { lines, changed } = await refreshPrStatus(ws);
 * console.log(lines.join("\n"), changed ? "(recorded)" : "");
 * ```
 */
export async function refreshPrStatus(
  ws: string,
  deps: Deps = defaultDeps(),
  // `gh: false` is check-in's sweep (SW-65): open → merged stays with `gh` in `pr status`.
  opts: { gh?: boolean; threads?: boolean } = {},
): Promise<{
  /** One status line per PR, then any issue move and record commit. */
  lines: string[];
  /** True when a PR file was rewritten. */
  changed: boolean;
  /** `gh pr view` of each PR still open, keyed by PR file path. */
  views: Map<string, PrView>;
}> {
  // SW-1051: the pass reads each PR file, then writes it, its events and the issue move; two at once would do all of it twice.
  const done = await withPrLock(ws, deps, () => refreshPrStatusLocked(ws, deps, opts));
  return done ?? { lines: [PR_LOCK_BUSY], changed: false, views: new Map() };
}

const PR_LOCK_BUSY = "another PR status pass is running";
const PR_LOCK_WAIT_MS = 30_000;

/** Runs *fn* holding `<ws>/.werkmeister/pr-status.lock`, waiting up to 30 s for another holder; `undefined` when it never frees. */
async function withPrLock<T>(ws: string, deps: Deps, fn: () => Promise<T>): Promise<T | undefined> {
  const file = path.join(dotDir(ws), "pr-status.lock");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // shortcut: polls rather than watches; two passes at once are rare and the wait is seconds.
  for (let waited = 0; !takeLock(file); waited += 100) {
    if (waited >= PR_LOCK_WAIT_MS) return undefined;
    await deps.sleep(100);
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(file, { force: true });
  }
}

async function refreshPrStatusLocked(
  ws: string,
  deps: Deps,
  opts: { gh?: boolean; threads?: boolean },
): Promise<{ lines: string[]; changed: boolean; views: Map<string, PrView> }> {
  const lines: string[] = [];
  const changed: string[] = [];
  const views = new Map<string, PrView>();
  // What this pass saw, by PR URL; it picks at most one issue move after the loop.
  const seen = {
    shipped: [] as PrFile[],
    merged: [] as string[],
    closed: [] as string[],
    changesRequested: [] as string[],
    reReview: [] as string[],
  };
  for (const f of readPrFiles(ws)) {
    const before = statusOf(f);
    const reviewBefore = f.fm["review"];
    const registryBefore = f.fm["registry_sync"];
    let notShipped = "";
    let partial = "";
    let queued = "";
    if (opts.gh !== false && before === "open" && f.fm["url"]) {
      const viewArgs = [
        "pr",
        "view",
        String(f.fm["url"]),
        "--json",
        "state,mergeCommit,reviewDecision,latestReviews,number,headRefOid,baseRefName,mergeable,statusCheckRollup,reviews,comments,files,createdAt,mergedAt",
      ];
      // SW-584: read as the GitHub App when it's set up, off the person's rate limit; any refusal reruns as the person.
      let token = await deps.ghToken?.(String(f.fm["repo"] ?? ""));
      let v = token
        ? await deps.run("gh", viewArgs, undefined, { GH_TOKEN: token })
        : await deps.run("gh", viewArgs);
      if (token && v.code !== 0) {
        currentLogger().warn(
          `${f.stem}: gh pr view as the GitHub App failed (${v.stderr.trim()}); retrying as gh's own login`,
        );
        refuseAppToken(String(f.fm["repo"] ?? ""));
        token = null;
        v = await deps.run("gh", viewArgs);
      }
      if (v.code !== 0) {
        lines.push(`${f.stem}: gh pr view failed — ${v.stderr.trim()}`);
        continue;
      }
      const view = JSON.parse(v.stdout) as PrView;
      if (view.state === "OPEN") {
        views.set(f.path, view);
        recordCiResult(ws, String(f.fm["url"]), view);
      }
      await recordPrSteps(ws, f, deps, token);
      const fixing = reason(f.fm["fixing"]);
      if (view.state === "OPEN" && fixing)
        lines.push(
          `${f.stem}: put on hold by pr hold: ${fixing} (lift it: werkmeister pr hold ${f.stem} --done)`,
        );
      const ahead =
        view.state === "OPEN" ? await aheadOfPr(repoDir(ws, f.dir), f, view.headRefOid, deps) : 0;
      if (ahead)
        lines.push(
          `${f.stem}: warning: ${f.fm["branch"]} has ${ahead} local commits PR head ${view.headRefOid?.slice(0, 7)} lacks; push them before it merges: git -C ${repoRel(ws, f.dir)} push --force-with-lease=${f.fm["branch"]}:${view.headRefOid} origin ${f.fm["branch"]}`,
        );
      if (opts.threads && view.state === "OPEN") {
        lines.push(...(await threadLines(f, deps)));
        const [place] = (await queuePositions([String(f.fm["url"])], deps.run)).values();
        if (place) queued = `, queued (#${place})`;
      }
      const noCi =
        view.state === "OPEN" ? await ciNeverStarted(repoDir(ws, f.dir), f, view, deps.run) : null;
      if (typeof noCi === "string") lines.push(`${f.stem}: ${noCi}`);
      else if (noCi) {
        const c = startCiCommands(repoRel(ws, f.dir), view.baseRefName ?? "main");
        lines.push(
          `${f.stem}: CI never started on ${noCi.head} (${noCi.minutes} min after the push, no workflow run). Push a new head: ${c.fetch}, then ${c.rebase} (or, if there is nothing to rebase, ${c.amend}), then ${c.push}`,
        );
      }
      // reviewDecision stays empty on a repo that requires no review; latestReviews still says it.
      const changesRequested =
        view.reviewDecision === "CHANGES_REQUESTED" ||
        (view.latestReviews ?? []).some((r) => r.state === "CHANGES_REQUESTED");
      const url = String(f.fm["url"]);
      if (view.state === "MERGED") {
        const pkgs = await releasePackages(repoDir(ws, f.dir), deps.repos[f.dir] ?? {}, view, deps);
        writePrFields(f, {
          status: "merged",
          merge_sha: view.mergeCommit?.oid ?? "",
          ...(view.headRefOid ? { head_sha: view.headRefOid } : {}),
          ...(touchesFragment(view) ? { registry_sync: "pending" } : {}),
          ...(shipsNothing(f, deps.repos[f.dir] ?? {}, view) ? { release: "none" } : {}),
          ...(pkgs ? { release_packages: pkgs } : {}),
        });
        recordPrEvent(ws, "pr.merged", url, view.mergedAt);
        seen.merged.push(url);
      } else if (view.state === "CLOSED") {
        writePrFields(f, {
          status: "closed",
          reason: reason(f.fm["reason"]) || "closed on GitHub",
        });
        seen.closed.push(url);
      } else if (changesRequested) {
        // `review` records the decision already acted on, so the move fires once per change.
        if (reviewBefore !== "changes_requested") {
          writePrFields(f, { review: "changes_requested" });
          seen.changesRequested.push(url);
        }
      } else if (reviewBefore === "changes_requested") {
        writePrFields(f, { review: undefined });
        seen.reReview.push(url);
      }
    }
    lines.push(...(await syncRegistryOnMerge(ws, f, deps)));
    if (statusOf(f) === "merged") {
      const repo = deps.repos[f.dir] ?? {};
      const dir = repoDir(ws, f.dir);
      const head = String(f.fm["head_sha"] ?? "");
      const unsent = await aheadOfPr(dir, f, head, deps);
      // skip_release only skips the gate's release check; a ship: tag repo still ships with its tag (#145).
      // release: none is the gate's finding that nothing needed a release (SW-193).
      if (unsent) {
        notShipped = `${f.fm["branch"]} has ${unsent} local commits the merged PR never got (its head ${head.slice(0, 7)}); carry them in a follow-up: werkmeister pr new ${f.dir} --slug <slug>, then cherry-pick them`;
      } else if (repo["ship"] !== "tag" || f.fm["release"] === "none") {
        writePrFields(f, { status: "shipped" });
      } else {
        await deps.run("git", ["-C", dir, "fetch", "-q", "--tags", "origin"]);
        const tags = await deps.run("git", [
          "-C",
          dir,
          "tag",
          "--contains",
          String(f.fm["merge_sha"]),
          "--list",
          String(repo["release_tag"]),
          "--sort=creatordate",
        ]);
        const tag =
          tags.code === 0
            ? tags.stdout
                .split("\n")
                .map((t) => t.trim())
                .find(Boolean)
            : undefined;
        // SW-712: a changesets monorepo release (<pkg>@* tags) can tag one package and fail another.
        // A single-package repo tags v* only, so it has no per-package tag to wait for.
        const missing: string[] = [];
        if (tag && String(repo["release_tag"]).includes("@"))
          for (const p of String(f.fm["release_packages"] ?? "").split(",")) {
            const pkg = p.trim();
            if (!pkg) continue;
            const sha = String(f.fm["merge_sha"]);
            const t = await deps.run("git", [
              "-C",
              dir,
              "tag",
              "--contains",
              sha,
              "--list",
              `${pkg}@*`,
            ]);
            if (t.code !== 0 || !t.stdout.trim()) missing.push(pkg);
          }
        if (tag && missing.length) partial = `partially released: ${missing.join(", ")} missing`;
        else if (tag) {
          writePrFields(f, { status: "shipped", release: tag });
          const date = await deps.run("git", [
            "-C",
            dir,
            "for-each-ref",
            "--format=%(creatordate:iso-strict)",
            `refs/tags/${tag}`,
          ]);
          recordPrEvent(ws, "release", String(f.fm["url"] ?? ""), date.stdout.trim(), tag);
          await recordReleaseQueue(ws, f, tag, deps);
        } else notShipped = await notShippedWhy(dir, f, String(repo["release_tag"]), deps);
      }
    }
    const after = statusOf(f);
    if (after === "shipped" && before !== "shipped") seen.shipped.push(f);
    if (
      after !== before ||
      f.fm["review"] !== reviewBefore ||
      f.fm["registry_sync"] !== registryBefore
    )
      changed.push(path.relative(ws, f.path));
    lines.push(
      `${f.stem}: ${after}${queued}${f.fm["release"] ? ` (${f.fm["release"]})` : ""}${f.fm["url"] ? ` ${f.fm["url"]}` : ""}`,
    );
    if (notShipped) lines.push(`${f.stem}: not shipped yet: ${notShipped}`);
    if (partial) lines.push(`${f.stem}: ${partial}`);
  }
  const moved = await moveIssueForPrs(ws, seen, deps);
  if (moved) lines.push(`issue ${moved}`);
  if (seen.merged.length || seen.shipped.length)
    lines.push(await deps.stop(ws, "a PR status check that found the PR merged or shipped"));
  if (changed.length)
    lines.push((await deps.commitRecord(ws, "chore: record PR status", changed)).message);
  return { lines, changed: changed.length > 0, views };
}

/**
 * `ci.result` for *pr*'s head, from the first status pass (`pr status`, each `pr watch` poll) that finds
 * every check finished (SW-1172); once per head, so a new push is a new result. Its time is the last check's end.
 */
function recordCiResult(ws: string, pr: string, view: PrView): void {
  const checks = view.statusCheckRollup ?? [];
  const commit = view.headRefOid ?? "";
  const pending = (c: (typeof checks)[number]) =>
    c.__typename === "StatusContext" ? PENDING_STATUS.has(c.state ?? "") : !c.conclusion;
  if (!commit || !checks.length || checks.some(pending)) return;
  const times = (k: "startedAt" | "completedAt") =>
    checks.map((c) => Date.parse(c[k] ?? "")).filter((t) => !Number.isNaN(t));
  const [starts, ends] = [times("startedAt"), times("completedAt")];
  const end = ends.length ? Math.max(...ends) : Date.now();
  // The line is logged at the last check's end, so with one only that month file can hold it (SW-1189): every poll, not the whole log.
  // shortcut: a job re-run on the same head that ends in the next month logs a second ci.result; read the prior month too if that shows in reports.
  let lines: string[];
  try {
    lines = ends.length
      ? fs.readFileSync(metricsPath(new Date(end).toISOString()), "utf8").split("\n")
      : workspaceSlice(ws);
  } catch {
    lines = [];
  }
  const logged = lines.some((l) => {
    try {
      const e = JSON.parse(l);
      return (
        e.event === "ci.result" &&
        e.workspace === path.basename(ws) &&
        e.pr === pr &&
        e.commit === commit
      );
    } catch {
      return false;
    }
  });
  if (logged) return;
  const failed = checks.some((c) =>
    c.__typename === "StatusContext"
      ? FAILED_STATUS.has(c.state ?? "")
      : FAILED_RUN.has(c.conclusion ?? ""),
  );
  const ticket = issueRefsOf(loadConfigFile(ws, null))[0];
  recordEvent(
    {
      event: "ci.result",
      workspace: path.basename(ws),
      ...(ticket && { ticket }),
      pr,
      commit,
      result: failed ? "error" : "ok",
      // "From the push": GitHub gives no push time, so the first check's start stands in for it.
      ...(starts.length && ends.length
        ? { duration_ms: Math.max(0, end - Math.min(...starts)) }
        : {}),
      ...runTag(ws),
    },
    new Date(end).toISOString(),
  );
  // SW-1221: each Actions job of the head, under the same once-per-head guard; the rollup holds the same times as `gh run view --json jobs`.
  for (const c of checks) {
    const run = /\/actions\/runs\/(\d+)\//.exec(c.detailsUrl ?? "")?.[1];
    const [start, stop] = [Date.parse(c.startedAt ?? ""), Date.parse(c.completedAt ?? "")];
    if (c.__typename !== "CheckRun" || !run || Number.isNaN(start) || Number.isNaN(stop)) continue;
    recordEvent(
      {
        event: "ci.job",
        workspace: path.basename(ws),
        run,
        job: c.name ?? "",
        // A skipped job can end before it starts.
        duration_ms: Math.max(0, stop - start),
        result: FAILED_RUN.has(c.conclusion ?? "") ? "error" : "ok",
        ...runTag(ws),
      },
      new Date(stop).toISOString(),
    );
  }
}

/** Logs a PR metrics event at GitHub's or the tag's time *at*; with no time or URL, warns and logs nothing rather than use the local clock (SW-779). */
function recordPrEvent(
  ws: string,
  event: "pr.open" | "pr.merged" | "release",
  pr: string,
  at: string | null | undefined,
  tag?: string,
): void {
  if (!pr || !at || Number.isNaN(Date.parse(at))) {
    warn(`metrics: no ${pr ? "time" : "PR URL"} for ${event} ${pr}`);
    return;
  }
  const base = prEventBase(ws, pr);
  recordEvent(
    event === "release" ? { event, ...base, tag: tag ?? "" } : { event, ...base },
    new Date(at).toISOString(),
  );
}

/** The fields each PR metrics line of the workspace at *ws* starts with. */
function prEventBase(ws: string, pr: string) {
  const ticket = issueRefsOf(loadConfigFile(ws, null))[0];
  return { workspace: path.basename(ws), ...(ticket && { ticket }), pr, ...runTag(ws) };
}

/**
 * SW-1211: logs each step of *f*'s PR that the log doesn't hold yet, at GitHub's times. A failed read is
 * logged and costs only the metric: the next pass, or `metrics rebuild` after the merge, reads it again.
 */
async function recordPrSteps(
  ws: string,
  f: PrFile,
  deps: Deps,
  token: string | null | undefined,
): Promise<void> {
  const url = String(f.fm["url"]);
  try {
    const { steps } = await prTimeline(url, String(f.fm["repo"] ?? ""), deps.run, token);
    // A line is in its own time's month file, so a poll reads those alone, not the whole log (SW-1189).
    const logs = new Map<string, string>();
    for (const { at, ...step } of steps) {
      const file = metricsPath(at);
      if (!logs.has(file)) logs.set(file, fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
      if (logs.get(file)?.includes(`"id":${JSON.stringify(step.id)}`)) continue;
      recordEvent({ ...step, ...prEventBase(ws, url) }, at);
    }
  } catch (e) {
    currentLogger().warn(`${f.stem}: could not log the PR's steps: ${(e as Error).message}`);
  }
}

/** SW-1211: logs when the version PR that released *f*'s PR as *tag* entered the merge queue; nothing when it can't be resolved. */
async function recordReleaseQueue(ws: string, f: PrFile, tag: string, deps: Deps): Promise<void> {
  const repo = String(f.fm["repo"] ?? "");
  try {
    const batch = await releaseQueuedAt(repo, tag, deps.run, await deps.ghToken?.(repo));
    if (batch)
      recordEvent(
        {
          event: "release.queue",
          ...prEventBase(ws, String(f.fm["url"] ?? "")),
          tag,
          version_pr: batch.versionPr,
        },
        batch.at,
      );
  } catch (e) {
    currentLogger().warn(
      `${f.stem}: could not log ${tag}'s release batch: ${(e as Error).message}`,
    );
  }
}

/** Why a merged `ship: tag` PR has no tag yet: the latest matching tag against the merge date (SW-389). */
async function notShippedWhy(dir: string, f: PrFile, pattern: string, deps: Deps): Promise<string> {
  const sha = f.fm["merge_sha"] ? String(f.fm["merge_sha"]) : "";
  let why = "merge commit unknown";
  if (sha) {
    const latest = (
      await deps.run("git", [
        "-C",
        dir,
        "for-each-ref",
        "--sort=-creatordate",
        "--count=1",
        "--format=%(refname:short) %(creatordate:iso-strict)",
        `refs/tags/${pattern}`,
      ])
    ).stdout.trim();
    why = `no release tag contains ${sha.slice(0, 7)}; `;
    if (!latest) why += `no tag matches ${pattern} yet`;
    else {
      const [tag, tagDate = ""] = latest.split(" ");
      const merged = (
        await deps.run("git", ["-C", dir, "log", "-1", "--format=%cI", sha])
      ).stdout.trim();
      why += `latest tag ${tag} (${tagDate})`;
      if (merged)
        why += ` ${Date.parse(tagDate) < Date.parse(merged) ? "predates" : "does not contain"} the merge (${merged})`;
    }
  }
  // skip_release can't tell a change that ships nothing from one checked on the host (#145, SW-393).
  if (reason(f.fm["skip_release"]))
    why += `; if it ships nothing, set \`release: none\` in ${path.basename(f.path)} and rerun \`werkmeister pr status\``;
  return why;
}

/**
 * SW-943: commits on the worktree's branch that the PR head lacks, counted only while the worktree
 * is on the PR's branch (a `pr new` follow-up branch carries them instead). 0 when unknown.
 */
export async function aheadOfPr(
  dir: string,
  f: PrFile,
  head: string | undefined,
  deps: Deps,
): Promise<number> {
  const branch = String(f.fm["branch"] ?? "");
  // The PR file names *head*, and git would read `--…` as an option.
  if (!head || !isCommitName(head) || !branch) return 0;
  const on = await deps.run("git", ["-C", dir, "symbolic-ref", "--short", "HEAD"]);
  if (on.code !== 0 || on.stdout.trim() !== branch) return 0;
  // Not the base's own commits: a `git pull origin main` after merge is no unpushed fixup.
  const base = `origin/${String(f.fm["base"] ?? "main")}`;
  const n = await deps.run("git", [
    "-C",
    dir,
    "rev-list",
    "--count",
    "--no-merges",
    `${head}..HEAD`,
    `^${base}`,
  ]);
  return n.code === 0 ? Number(n.stdout.trim()) || 0 : 0;
}

/**
 * SW-712: the public packages a merged PR's own changesets name, read at its head, comma-joined;
 * "" outside a changesets `ship: tag` repo or when none can be read. Private packages are left out:
 * changesets tags only what it publishes.
 */
async function releasePackages(
  dir: string,
  repo: Record<string, unknown>,
  v: PrView,
  deps: Deps,
): Promise<string> {
  const head = v.headRefOid;
  if (repo["ship"] !== "tag" || !String(repo["release_check"] ?? "").includes("changeset") || !head)
    return "";
  const names = new Set<string>();
  for (const { path: p = "" } of v.files ?? []) {
    if (!/^\.changeset\/(?!README\.md$)[^/]+\.md$/.test(p)) continue;
    const r = await deps.run("git", ["-C", dir, "show", `${head}:${p}`]);
    const front = r.code === 0 ? (r.stdout.split(/^---\s*$/m)[1] ?? "") : "";
    for (const m of front.matchAll(/^\s*["']?([^"':\s]+)["']?\s*:/gm)) names.add(m[1]);
  }
  // SW-952: a `fixed` group versions and publishes together, so naming one member releases them all.
  if (names.size) {
    const cfg = await deps.run("git", ["-C", dir, "show", `${head}:.changeset/config.json`]);
    let fixed: unknown = [];
    try {
      fixed = cfg.code === 0 ? JSON.parse(cfg.stdout).fixed : [];
    } catch {
      // unreadable config: no groups to widen by
    }
    for (const group of Array.isArray(fixed) ? fixed : [])
      if (Array.isArray(group) && group.some((g) => names.has(g)))
        // shortcut: glob members are not expanded, so a changeset naming only a glob-matched package doesn't widen its group; expand against the repo's package names if a glob-fixed repo needs it (SW-1232).
        for (const g of group) if (typeof g === "string" && !/[*?{[]/.test(g)) names.add(g);
  }
  const named: string[] = [];
  for (const name of names) {
    // shortcut: matches biome's `"name": "x"` formatting only; a differently spaced private package.json reads public.
    const hits = await deps.run("git", [
      "-C",
      dir,
      "grep",
      "-l",
      "-F",
      `"name": "${name}"`,
      head,
      "--",
      "*package.json",
    ]);
    let priv = false;
    for (const hit of hits.code === 0 ? hits.stdout.split("\n").filter(Boolean) : []) {
      try {
        const pj = JSON.parse((await deps.run("git", ["-C", dir, "show", hit])).stdout);
        if (pj.name === name && pj.private === true) priv = true;
      } catch {
        // unreadable package.json: not this package
      }
    }
    if (!priv) named.push(name);
  }
  return named.join(", ");
}

// skip_release alone also covers a changeset checked on the host (#145), so only a merged diff
// with no changeset ships nothing (SW-514). gh lists at most 100 files: a list that long may hide one.
const shipsNothing = (f: PrFile, repo: Record<string, unknown>, v: PrView): boolean =>
  Boolean(reason(f.fm["skip_release"])) &&
  !f.fm["release"] &&
  repo["ship"] === "tag" &&
  String(repo["release_check"] ?? "").includes("changeset") &&
  v.files !== undefined &&
  v.files.length < 100 &&
  !v.files.some((x) => /^\.changeset\/(?!README\.md$)[^/]+\.md$/.test(x.path ?? ""));

// The literal path: GitHub always reports `/`, while FRAGMENT_REL is built with path.join.
const touchesFragment = (v: PrView): boolean =>
  (v.files ?? []).some((f) => f.path === ".werkmeister/services.yaml");

const readText = (file: string): string | null =>
  fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;

/**
 * A merged PR changed its repo's registry fragment (SW-340): with `repo.sync_on_merge: auto`,
 * fast-forward the clean source checkout and sync; otherwise, or when that can't run, flag
 * the card. `pending` runs once; `needed` retries only under auto. Never throws.
 */
async function syncRegistryOnMerge(ws: string, f: PrFile, deps: Deps): Promise<string[]> {
  const state = f.fm["registry_sync"];
  // SW-892: an autonomous run can write this PR file, so the pull and sync wait for the person (as `warn`).
  const auto = deps.repos[f.dir]?.["sync_on_merge"] === "auto" && !readAutonomous(ws);
  if (state !== "pending" && !(state === "needed" && auto)) return [];
  const url = String(f.fm["url"] ?? "");
  const notice = `registry sync needed: ${f.dir} fragment changed in ${url}`;
  const fail = (why?: string): string[] => {
    // The card reads `registry_sync: needed` itself (SW-487).
    writePrFields(f, { registry_sync: "needed" });
    return [why ? `${notice} (${why})` : notice];
  };
  if (!auto) return fail();
  try {
    const src = await deps.sourceOf(repoDir(ws, f.dir));
    if (!src) return fail("no source checkout");
    const base = String(f.fm["base"] ?? "");
    const branch = (
      await deps.run("git", ["-C", src, "rev-parse", "--abbrev-ref", "HEAD"])
    ).stdout.trim();
    if (branch !== base) return fail(`checkout is on ${branch || "?"}, not ${base}`);
    const dirty = await deps.run("git", [
      "-C",
      src,
      "status",
      "--porcelain",
      "--untracked-files=no",
    ]);
    if (dirty.code !== 0 || dirty.stdout.trim()) return fail("checkout has uncommitted changes");
    const pull = await deps.run("git", ["-C", src, "pull", "--ff-only"]);
    if (pull.code !== 0) return fail(`pull failed: ${pull.stderr.trim().split("\n")[0]}`);
    const target = servicesYamlPath();
    const before = readText(target);
    const [step] = deps.syncRegistry();
    if (!step?.ok) return fail(`sync failed: ${step?.detail ?? "no result"}`);
    const c = registryChanges(before, readText(target) ?? "");
    writePrFields(f, { registry_sync: "synced" });
    const groups = (["added", "removed", "changed"] as const)
      .filter((k) => c[k].length)
      .map((k) => `${k} ${c[k].join(", ")}`);
    const lines = [
      `registry synced for ${f.dir} (${url}): ${groups.join("; ") || "no service changes"}`,
    ];
    const stale = new Set(
      [...c.changed, ...c.removed]
        .filter((l) => l.startsWith("services.") || l.startsWith("setup_services."))
        .map((l) => l.slice(l.indexOf(".") + 1)),
    );
    for (const r of deps.runningServices()) {
      const hit = r.services.filter((s) => stale.has(s));
      // `feature up`, not `restart`: only up re-renders compose.yml from the new registry.
      if (hit.length)
        lines.push(
          `${r.feature} runs changed ${hit.join(", ")}: run werkmeister feature up ${r.feature} to apply`,
        );
    }
    return lines;
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

const shippedComment = (files: PrFile[]): string =>
  `Shipped: ${files.map((f) => `${f.fm["release"] === "none" ? "merge, no release" : (f.fm["release"] ?? "merge")} — ${f.fm["url"]}`).join("; ") || "no PRs"}`;

// Basenames too common to say a ticket is about this PR's file.
const GENERIC_FILES = new Set([
  "index.ts",
  "index.js",
  "README.md",
  "package.json",
  "CHANGELOG.md",
]);

/**
 * SW-1312: once the issue moves to Done, other open tickets the release may have covered. Searches
 * the lead issue's title; a ticket whose text names a file the PR changed gets a comment, one
 * matching only the words is printed. Runs only on the move to Done, so a rerun comments nothing.
 * Never fails the move.
 */
async function overlapNotice(
  ws: string,
  refs: string[],
  shipped: PrFile[],
  wsCfg: Record<string, unknown> | null,
  deps: Deps,
): Promise<string> {
  const lead = refs[0];
  try {
    const { tracker } = trackingOf(wsCfg, lead, deps);
    if (typeof tracker.searchOpen !== "function") return "";
    const title = (await tracker.fetchIssue(lead))?.title?.trim();
    if (!title) return "";
    const changed = new Set<string>();
    for (const f of shipped) {
      const r = await deps.run("git", [
        "-C",
        repoDir(ws, f.dir),
        "diff",
        "--name-only",
        `origin/${String(f.fm["base"] ?? "main")}...HEAD`,
      ]);
      for (const p of r.stdout.split("\n").filter((p) => p && !p.startsWith(".changeset/")))
        changed.add(p);
    }
    // Only a full repo path is evidence enough to comment; a basename (pr_lifecycle.ts) is in many tickets.
    const names = (text: string) => [...changed].find((p) => p.includes("/") && text.includes(p));
    const nameOnly = (text: string) =>
      [...changed].find(
        (p) =>
          !GENERIC_FILES.has(path.basename(p)) &&
          path.basename(p).length >= 8 &&
          text.includes(path.basename(p)),
      );
    const own = new Set(refs);
    const lines: string[] = [];
    for (const i of await tracker.searchOpen(title)) {
      if (own.has(i.ref)) continue;
      const text = `${i.title ?? ""}\n${i.description ?? ""}`;
      const file = names(text);
      const base = file ? undefined : nameOnly(text);
      if (base)
        lines.push(
          `  ${i.ref} may overlap (names ${path.basename(base)}, not its path): ${i.title ?? ""}`,
        );
      else if (file) {
        await tracker.updateIssue(i.ref, {
          comment: `Part of this may have shipped in ${lead}: its PR changed ${file} (${shipped.map((f) => f.fm["url"]).join(", ")}). Check what is left before starting it.`,
        });
        lines.push(`  ${i.ref} names ${file}, which shipped: commented on it`);
      } else lines.push(`  ${i.ref} may overlap (same words, no file in common): ${i.title ?? ""}`);
    }
    return lines.length ? `Open tickets that may overlap ${lead}:\n${lines.join("\n")}` : "";
  } catch (e) {
    return `could not look for open tickets overlapping ${lead}: ${(e as Error).message}`;
  }
}

/** The one issue move a `pr status` pass owes, first rule that holds; "" when none. */
async function moveIssueForPrs(
  ws: string,
  seen: {
    shipped: PrFile[];
    merged: string[];
    closed: string[];
    changesRequested: string[];
    reReview: string[];
  },
  deps: Deps,
): Promise<string> {
  const anything = Object.values(seen).some((v) => v.length);
  const wsCfg = anything ? loadConfigFile(ws, null) : null;
  const refs = issueRefsOf(wsCfg);
  if (!refs.length) return "";
  const files = readPrFiles(ws);
  const state = lifecycleOf(ws).state;
  const move = (point: Parameters<typeof moveIssue>[2], comment: string, back = false) =>
    eachIssue(refs, (ref) =>
      withTracking(wsCfg, ref, deps, ({ tracker, statuses }) =>
        moveIssue(tracker, ref, point, statuses, { comment, back }),
      ),
    );
  // A multi-repo workspace is done only when every PR has settled.
  if (seen.shipped.length && state === "shipped") {
    const shipped = files.filter((f) => statusOf(f) === "shipped");
    const moved = await move("done", shippedComment(shipped));
    const notice = await overlapNotice(ws, refs, shipped, wsCfg, deps);
    return [moved, notice].filter(Boolean).join("\n");
  }
  if (seen.merged.length && files.every((f) => PAST_MERGE.has(statusOf(f))))
    return move("merged", `Merged: ${seen.merged.join(", ")}`);
  if (seen.changesRequested.length)
    return move("in_progress", `Changes requested: ${seen.changesRequested.join(", ")}`, true);
  if (seen.closed.length && !files.some((f) => statusOf(f) === "open"))
    return move("in_progress", `PR closed without merging: ${seen.closed.join(", ")}`, true);
  if (seen.reReview.length) return move("in_review", `Back in review: ${seen.reReview.join(", ")}`);
  return "";
}

// ---- PR callbacks (#236) ---------------------------------------------------
// `pr open` writes `session` (and `host_session` inside the desktop app) into the PR file;
// a watch pass tells that session once per status change, tracked by `notified`.

/**
 * One message owed to the Claude session that opened a PR, for example that
 * the PR merged or a check failed. {@link watchPrs} returns these in `desktop`
 * when called with `desktop: true`, for you to deliver to sessions open in the
 * Claude desktop app.
 *
 * @example
 * ```ts
 * import { type PrCallback, watchPrs } from "werkmeister-core/sdk";
 *
 * const { desktop } = await watchPrs({ desktop: true });
 * const owed: PrCallback[] = desktop.filter((cb) => cb.hostSession !== null);
 * for (const cb of owed) console.log(`${cb.hostSession}: ${cb.message}`);
 * ```
 */
export interface PrCallback {
  /** The workspace folder's absolute path. */
  ws: string;
  /** The PR's code worktree directory name. */
  dir: string;
  /** The PR's GitHub URL. */
  url: string;
  /** The Claude Code session id to resume with the message. */
  session: string;
  /** The folder the session started in, which resuming it needs; null when the PR was opened by an older werkmeister. */
  sessionDir: string | null;
  /** The desktop app's `local_…` session id when the PR was opened there, else null. Such a session must get the message through the desktop app, not a headless resume. */
  hostSession: string | null;
  /** The text to send the session, e.g. "PR … merged. Run `werkmeister pr status` …". */
  message: string;
}

const LOCK_STALE_MS = 15 * 60_000;
// A headless resume beside a live VS Code panel would run two turns on one session.
const SESSION_BUSY_MS = 5 * 60_000;

/**
 * Claude Code exports both ids to every Bash command, so the session running `pr open`
 * names itself; a person typing it in a plain shell gets the workspace's newest session.
 */
export async function callbackFields(
  ws: string,
  env: NodeJS.ProcessEnv,
): Promise<Record<string, string>> {
  const session =
    env["CLAUDE_CODE_SESSION_ID"] ||
    (await resolveSessionSource(path.basename(ws)).catch(() => null))?.sessionId;
  if (!session) return {};
  const host = env["CLAUDE_CODE_HOST_SESSION_ID"];
  const cwd = await sessionStartDir(ws, session);
  return { session, ...(host && { host_session: host }), ...(cwd && { session_cwd: cwd }) };
}

export function callbackMessage(status: string, url: string, release?: string): string | null {
  if (status === "merged")
    return `PR ${url} merged. Run \`werkmeister pr status\`, then follow the workspace router.`;
  if (status === "shipped")
    return `PR ${url} shipped${release && release !== "none" ? ` in ${release}` : ""}. Ask the person whether to run \`werkmeister workspace close\`.`;
  if (status === "closed") return `PR ${url} was closed. Report it to the person.`;
  return null;
}

// ---- Open-PR wakes (SW-160) ------------------------------------------------
// While a PR is open, a pass also wakes its session on a failed check, a review, a conflict or CI that never
// started, claimed in `notified_checks` / `notified_queue` / `notified_review` / `notified_conflict` / `notified_no_ci`.

/**
 * A pull request as `gh pr view --json` reports it: the fields werkmeister
 * reads to track a PR. Every field is optional. {@link refreshPrStatus}
 * returns one per PR still open, in `views`; the checks, reviews, comments and
 * merge-conflict fields are filled only for an open PR.
 *
 * @example
 * ```ts
 * import { type PrView, refreshPrStatus, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const { views } = await refreshPrStatus(await resolveWorkspaceDir("my-workspace"));
 * const failing = (v: PrView) =>
 *   (v.statusCheckRollup ?? []).filter((c) => (c.conclusion ?? c.state) === "FAILURE");
 * for (const [file, v] of views)
 *   console.log(
 *     file,
 *     v.mergeable,
 *     failing(v).map((c) => c.name ?? c.context),
 *   );
 * ```
 */
export interface PrView {
  /** `OPEN`, `MERGED` or `CLOSED`. */
  state?: string;
  /** When the PR was opened, UTC ISO (e.g. `2026-11-21T17:15:49Z`). */
  createdAt?: string;
  /** When it merged, UTC ISO; null until then. */
  mergedAt?: string | null;
  /** The merge commit; null until merged. */
  mergeCommit?: {
    /** Its SHA. */
    oid?: string;
  } | null;
  /** `APPROVED`, `CHANGES_REQUESTED` or `REVIEW_REQUIRED`; empty when no review is required. */
  reviewDecision?: string;
  /** Each reviewer's most recent review. */
  latestReviews?: Array<{
    /** e.g. `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`. */
    state?: string;
  }>;
  /** The PR number on GitHub. */
  number?: number;
  /** SHA of the PR branch's head commit. */
  headRefOid?: string;
  /** The branch the PR merges into. */
  baseRefName?: string;
  /** `MERGEABLE`, `CONFLICTING` or `UNKNOWN` (GitHub still computing). */
  mergeable?: string;
  /** The head commit's checks: GitHub Actions check runs and commit statuses mixed. */
  statusCheckRollup?: Array<{
    /** `CheckRun` or `StatusContext`, which says which of the fields below are set. */
    __typename?: string;
    /** A check run's name. */
    name?: string;
    /** A commit status's name. */
    context?: string;
    /** A check run's result (e.g. `SUCCESS`, `FAILURE`); empty while it runs. */
    conclusion?: string;
    /** A commit status's state (e.g. `SUCCESS`, `FAILURE`, `PENDING`). */
    state?: string;
    /** A check run's page. */
    detailsUrl?: string;
    /** A commit status's page. */
    targetUrl?: string;
    /** When the check run or commit status started (ISO time). */
    startedAt?: string;
    /** When a check run finished (ISO time); unset while it runs. */
    completedAt?: string;
  }>;
  /** Every submitted review, oldest first. */
  reviews?: Array<{
    /** GraphQL node id (`PRR_…`). */
    id?: string;
    /** Who submitted it. */
    author?: {
      /** GitHub username. */
      login?: string;
    };
    /** e.g. `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`. */
    state?: string;
    /** The review's top-level text (Markdown); empty for a bare approval. */
    body?: string;
    /** ISO 8601 time it was submitted. */
    submittedAt?: string;
  }>;
  /** Conversation comments on the PR, oldest first (not line comments). */
  comments?: Array<{
    /** GraphQL node id (`IC_…`). */
    id?: string;
    /** Who wrote it. */
    author?: {
      /** GitHub username. */
      login?: string;
    };
    /** The comment text (Markdown). */
    body?: string;
    /** ISO 8601 time it was posted. */
    createdAt?: string;
  }>;
  /** The files the PR changes. */
  files?: Array<{
    /** Repo-relative path. */
    path?: string;
  }>;
}

export type WakeEvent =
  | { kind: "check"; name: string; cause: string }
  | { kind: "review"; quote: string; repo?: string; threads?: ReviewThread[] }
  | { kind: "conflict"; base: string; moved: string; dir: string; branch: string; head: string }
  | { kind: "no-ci"; head: string; minutes: number; dir: string; base: string; retried: boolean };

const FAILED_RUN = new Set(["FAILURE", "TIMED_OUT", "STARTUP_FAILURE"]);
const FAILED_STATUS = new Set(["FAILURE", "ERROR"]);
const PENDING_STATUS = new Set(["PENDING", "EXPECTED"]);
// How a comment that asks for nothing starts: a CI report (ci.yml's coverage-comment job), and the review bot
// graphify-labs' notice that its free reviews are used up (SW-1718). At the start only: a real review can carry the notice.
const QUIET_MARKERS = ["<!-- werkmeister:quiet", "<!-- graphify-review-cap-notice"];
// SW-1729: each message that names a push says when the gate follows it, as rule 5 does.
const AFTER_REVIEW = "once its automated review is in (rule 5)";

const LOG_TIME = /^\d{4}-\d\d-\d\dT[\d:.]+Z ?/;
// By line shape, as FAILING_TEST: a passing or skipped test's name can hold "fail" or "error" (SW-1746).
const PASSING_TEST = /^\s*(?:\S+:\s+)?(?:ok \d+\b|[✓✔﹣] |# Subtest:|[#ℹ] fail 0\b)/;

/** *lines* from the output of the step that failed first: a whole job's log starts with the steps that passed. */
function fromFailedStep(lines: string[]): string[] {
  const failedAt = lines.findIndex((l) => l.startsWith("##[error]"));
  if (failedAt < 0) return lines;
  let step = failedAt;
  while (step >= 0 && !lines[step]?.startsWith("##[group]Run ")) step--;
  // The group holds the step's own script and env, which can name errors too.
  const output = step < 0 ? -1 : lines.indexOf("##[endgroup]", step);
  return output < 0 || output > failedAt ? lines : lines.slice(output + 1);
}

/**
 * The failed tests, the failed step's error lines, then the others, 20 at most, of a job's log: `gh run view --log-failed`'s
 * `<job>\t<step>\t<time> <text>` per line, or the API's `<time> <text>`.
 */
export function failureExcerpt(log: string): string {
  const lines = stripAnsi(log)
    .split(/\r?\n/)
    .map((l) => (LOG_TIME.test(l) ? l : l.split("\t").slice(2).join("\t") || l))
    .map((l) => l.replace(LOG_TIME, ""));
  const plain = (from: string[]) => from.map((l) => l.replace(/^##\[error\]/, "error: "));
  const text = (from: string[]) =>
    plain(from)
      .filter((l) => l.trim() && !/\bwarn(ing)?\b/i.test(l) && !/^##\[(end)?group\]/.test(l))
      .filter((l) => !PASSING_TEST.test(l));
  const errorsIn = (from: string[]) =>
    text(from).filter((l) => !FAILING_TEST.test(l) && /error|fail|✖|not ok|assert/i.test(l));
  const failed = plain(lines).filter((l) => FAILING_TEST.test(l));
  // The rest stays, after the failed step's own errors: the cause can be above that step (SW-1746).
  const found = [...new Set([...failed, ...errorsIn(fromFailedStep(lines)), ...errorsIn(lines)])];
  return (found.length ? found.slice(0, 20) : text(lines).slice(-20)).join("\n");
}

const indent = (s: string) =>
  s
    .split("\n")
    .map((l) => `    ${l}`)
    .join("\n");

// SW-1379: each command matches a workspace allow rule (hooks_gen.ts GIT_EXACT, `add`), and none opens an
// editor, as `rebase --continue` alone does. `-C REBASE_HEAD` keeps the author and message; `--no-edit` doesn't.
// shortcut: the rebase rule names main only, so another base asks; and git's rare rebase.backend=apply stays stopped at
// `--continue` after the commit (`--merge` in the step and its rule would fix that).
const handRebaseSteps = (wt: string, base: string) =>
  [
    "Finish by hand from the workspace root, each command on its own, as written (no cd, -c or &&):",
    `  git -C ${wt} rebase --no-update-refs origin/${base}`,
    `Never hand-merge a generated file: take ${base}'s copy and regenerate it.`,
    // SW-1649: union keeps both sides' lines without a conflict, so a stale line is committed unseen.
    `One marked merge=union in .gitattributes is never named as a conflict: at each stop, check every \`linguist-generated\` file in \`git -C ${wt} diff --cached --stat\` too.`,
    "At each stop, resolve the files it names, then:",
    `  git -C ${wt} add <file>`,
    `  git -C ${wt} commit -C REBASE_HEAD`,
    `  git -C ${wt} rebase --continue`,
    'If the commit says there is nothing to commit, go on to rebase --continue. Done at "Successfully rebased".',
  ].join("\n");

// SW-494: a merge from the base leaves GitHub unable to rebase-merge, and the agent can't force-push.
const conflictSteps = (e: Extract<WakeEvent, { kind: "conflict" }>) =>
  [
    `  Rebase, never merge ${e.base} in (GitHub can't rebase-merge a branch with a merge from its base):`,
    // SW-1292: pr rebase also regenerates the repo's generated files at each rebased commit.
    `    git -C ${e.dir} fetch origin ${e.base}`,
    `    werkmeister pr rebase ${path.basename(e.dir)}`,
    "  It regenerates a generated file (a snapshot) at each commit with the repo's registry regenerate:. If it stops on a conflict it aborts and names the files. Then, or if the command is refused:",
    indent(handRebaseSteps(e.dir, e.base)),
    // SW-890: the lease is the head this wake saw (conflict_head), so a fetch can't move it.
    "  Then push it (a lease on the PR head this message saw; refuses anything but this workspace's own clean branch):",
    `    werkmeister pr push ${path.basename(e.dir)}`,
    // SW-1225: an allow rule matches only when every segment does; any other segment sends the line to the classifier.
    "  Run it exactly like that, from the workspace root: no cd && or pipe. Any extra segment sends the line to auto mode's classifier, which can refuse it as a force-push.",
    `  and, ${AFTER_REVIEW}, rerun the gate's tests.`,
  ].join("\n");

const startCiSteps = (e: Extract<WakeEvent, { kind: "no-ci" }>) => {
  const c = startCiCommands(e.dir, e.base);
  return [
    "  Start it by pushing a new head; pushing the same commit again starts nothing:",
    `    ${c.fetch}`,
    `    ${c.rebase}`,
    '  If it says "not clean", commit that work first: the amend below would fold staged edits into the last commit.',
    '  If it says "nothing to rebase", or you can\'t run it, make the new head this way instead:',
    `    ${c.amend}`,
    "  Then push it, from the workspace root, exactly as written (no cd, && or pipe):",
    `    ${c.push}`,
  ].join("\n");
};

// SW-1458: the queue refuses a PR with an unresolved thread, outdated ones included.
const threadSteps = (e: Extract<WakeEvent, { kind: "review" }>) =>
  e.threads?.length
    ? [
        "",
        "  Unresolved threads (main requires every one resolved before the queue takes the PR):",
        ...e.threads.map((t) => `    ${t.url}  thread ${t.id}${t.isOutdated ? " (outdated)" : ""}`),
        "  After you address each, from the workspace root:",
        `    werkmeister pr thread ${e.repo} <thread> --fixed <sha>             the pushed commit that fixed it`,
        `    werkmeister pr thread ${e.repo} <thread> --declined "<why>"        a false positive or out of scope`,
        `    werkmeister pr thread ${e.repo} <thread> --outdated "<what changed>"  outdated, the code it pointed at is gone`,
        `    werkmeister pr thread ${e.repo} <thread> --ask "<question>"        needs the person; stays open for /check-in`,
      ].join("\n")
    : "";

// SW-1696: PRs merged while the fix was still local, since nothing on them said it was coming.
const holdSteps = (events: WakeEvent[]) => {
  const repo = events.find((e) => e.kind === "review" && e.repo) as { repo?: string } | undefined;
  return [
    "",
    "  If it needs a code change, first show that the PR is not ready to merge, from the workspace root:",
    `    werkmeister pr hold ${repo?.repo ? `${repo.repo} ` : ""}"<what you are fixing>"`,
    readyAgain(repo?.repo),
    "  A pr push for something else first (a rebase, a failed check) also marks it ready: then run pr hold again.",
  ].join("\n");
};

/** One message for every new event on a PR; each block opens with SW-160's sentence. */
export function wakeMessage(url: string, events: WakeEvent[]): string {
  const blocks = [
    ...events.flatMap((e) =>
      e.kind === "check"
        ? [`check ${e.name} failed on PR ${url}, fix it.\n  Cause:\n${indent(e.cause)}`]
        : [],
    ),
    ...(events.some((e) => e.kind === "review")
      ? [
          `address the review on PR ${url}:\n${events
            .flatMap((e) => (e.kind === "review" ? [indent(e.quote)] : []))
            .join(
              "\n",
            )}${holdSteps(events)}${events.map((e) => (e.kind === "review" ? threadSteps(e) : "")).join("")}`,
        ]
      : []),
    ...events.flatMap((e) =>
      e.kind === "conflict"
        ? [
            `PR ${url} conflicts with ${e.base}, resolve it.${e.moved ? `\n  Base moved:\n${indent(e.moved)}` : ""}\n${conflictSteps(e)}`,
          ]
        : [],
    ),
    ...events.flatMap((e) =>
      e.kind === "no-ci"
        ? [
            e.retried
              ? `CI never started on ${e.head} (PR ${url}) either: a new head did not help, so don't push another.\n  Ask the person to check that Actions is on and up (https://www.githubstatus.com) and that the last commit's message has no [skip ci].`
              : `CI never started on ${e.head} (PR ${url}): ${e.minutes} min after the push GitHub has no workflow run, check or status for it.\n${startCiSteps(e)}`,
          ]
        : [],
    ),
  ];
  const toPush = events.some((e) => e.kind !== "no-ci" || !e.retried);
  return `${blocks.join("\n\n")}\n\nFollow the workspace router${toPush ? "; push the fix to the PR's branch" : ""}.`;
}

/** The first lines of a comment; when that isn't all of it, says so with *full*, the command that prints it (SW-1691). */
const quoteOf = (author: string | undefined, body: string, full: string, where = "") => {
  const all = body.trim();
  const shown = all
    .split("\n")
    .slice(0, 5)
    .map((l) => l.slice(0, 200))
    .join("\n");
  const note = shown === all ? "" : `\n(shortened; the full comment: ${full})`;
  return `${author ?? "someone"}${where ? ` on ${where}` : ""}: ${(shown + note).replaceAll("\n", "\n  ")}`;
};

// ---- Review threads (SW-1458) ----------------------------------------------
// main's ruleset requires every review thread resolved before the queue takes a PR.

/** One review thread on a PR, with its first comment's link and diff hunk. */
export interface ReviewThread {
  /** The thread's GraphQL node id (`PRRT_…`). */
  id: string;
  /** True once someone resolved it. */
  isResolved: boolean;
  /** True when a later push changed the lines it points at. */
  isOutdated: boolean;
  /** False when the reading token can't resolve it (a missing scope); absent in older reads. */
  viewerCanResolve?: boolean;
  /** The repo-relative file it is on. */
  path: string;
  /** The first comment's URL. */
  url: string;
  /** The first comment's diff hunk; its last line is the line commented on. */
  diffHunk: string;
}

const THREADS_QUERY =
  "query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){headRefOid headRefName isCrossRepository reviewThreads(first:100){nodes{id isResolved isOutdated viewerCanResolve path comments(first:1){nodes{url diffHunk}}}}}}}";

/** *url*'s `owner/name` and PR number, or null when it is not a PR URL. */
function prOfUrl(url: string): { repo: string; n: number } | null {
  const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
  return m ? { repo: m[1] as string, n: Number(m[2]) } : null;
}

/** The PR's review threads and head, or gh's error (a failed or unparsable read). */
// shortcut: the first 100 threads; a PR with more reads as unread, page it if one ever shows up.
export async function reviewThreads(
  url: string,
  deps: Pick<Deps, "run">,
): Promise<{ head: string; branch: string; fork: boolean; threads: ReviewThread[] } | string> {
  const pr = prOfUrl(url);
  if (!pr) return `not a GitHub PR URL: ${url}`;
  const [o, r] = pr.repo.split("/") as [string, string];
  const res = await deps.run("gh", [
    "api",
    "graphql",
    "-F",
    `n=${pr.n}`,
    "-f",
    `o=${o}`,
    "-f",
    `r=${r}`,
    "-f",
    `query=${THREADS_QUERY}`,
  ]);
  if (res.code !== 0) return res.stderr.trim() || `gh exit ${res.code}`;
  try {
    const p = JSON.parse(res.stdout).data.repository.pullRequest;
    const nodes = p.reviewThreads.nodes as Array<{
      id: string;
      isResolved: boolean;
      isOutdated: boolean;
      viewerCanResolve?: boolean;
      path: string;
      comments: { nodes: Array<{ url?: string; diffHunk?: string }> };
    }>;
    if (nodes.length >= 100) return "100 or more review threads; resolve them on GitHub";
    return {
      head: String(p.headRefOid ?? ""),
      branch: String(p.headRefName ?? ""),
      fork: Boolean(p.isCrossRepository),
      threads: nodes.map((t) => ({
        id: t.id,
        isResolved: t.isResolved,
        isOutdated: t.isOutdated,
        viewerCanResolve: t.viewerCanResolve,
        path: t.path,
        url: t.comments.nodes[0]?.url ?? url,
        diffHunk: t.comments.nodes[0]?.diffHunk ?? "",
      })),
    };
  } catch {
    return `unreadable reply: ${res.stdout.slice(0, 200)}`;
  }
}

/** The blocker line for *threads*' unresolved ones, or null when every one is resolved. */
export function unresolvedLine(threads: ReviewThread[]): string | null {
  const open = threads.filter((t) => !t.isResolved);
  return open.length
    ? `${open.length} unresolved review threads: ${open.map((t) => t.url).join(", ")}`
    : null;
}

/** `pr status` / `pr open`'s line naming *f*'s PR's unresolved threads; none when all are resolved. */
async function threadLines(f: PrFile, deps: Pick<Deps, "run">): Promise<string[]> {
  const read = await reviewThreads(String(f.fm["url"] ?? ""), deps);
  if (typeof read === "string") return [`${f.stem}: review threads unread — ${read}`];
  const line = unresolvedLine(read.threads);
  return line ? [`${f.stem}: ${line}`] : [];
}

/** What the session decided about a thread: `ask` leaves it open for the person. */
export type ThreadVerdict =
  | { fixed: string }
  | { declined: string }
  | { outdated: string }
  | { ask: string };

const SCOPE_HINT = (repo: string) =>
  `your gh token can't resolve review threads: a classic token needs the repo scope (gh auth refresh -s repo); a fine-grained one needs Pull requests: Read and write on ${repo}`;
const FORBIDDEN = /FORBIDDEN|Resource not accessible|must have push access/i;

/**
 * `werkmeister pr thread`: reply to one review thread on this workspace's open PR in *only*'s
 * worktree, then resolve it, or (`ask`) leave it open and list it in `review_asks:` for `/check-in`.
 * Reaches only that PR's own threads; an outdated verdict is refused while the commented line is still there.
 */
export async function threadVerdict(
  ws: string,
  only: string | undefined,
  id: string,
  verdict: ThreadVerdict,
  given: Pick<Deps, "run"> = defaultDeps(),
): Promise<{ ok: boolean; lines: string[] }> {
  const refuse = (why: string) => ({ ok: false, lines: [`refused: ${why}`] });
  const all = readPrFiles(ws);
  const files = all.filter(
    (f) => (!only || f.stem === only || f.dir === only) && statusOf(f) === "open" && f.fm["url"],
  );
  if (files.length !== 1)
    return refuse(
      files.length
        ? `${files.length} open PRs; name the worktree: werkmeister pr thread <repo> ${id} …`
        : `no open PR${only ? ` for ${only}` : ""} (a PR file with status: open and a url)`,
    );
  const f = files[0] as PrFile;
  const url = String(f.fm["url"]);
  if (!/^PRRT_[A-Za-z0-9_-]+$/.test(id)) return refuse(`${id} is not a review thread id (PRRT_…)`);
  if (!Object.values(verdict)[0]?.trim()) return refuse("the verdict needs its text");
  const stray = strayFile(ws, f);
  if (stray) return refuse(stray);
  // Read with the check, so a folder swapped during the calls below can't change it.
  const own = ownBranch(ws);
  const deps = ownWorktree(ws, f.dir, given.run);
  if ("why" in deps)
    return refuse(
      deps.unset ? deps.why : `${f.dir} is not one of this workspace's worktrees (${deps.why})`,
    );
  const { dir } = deps;
  // The PR file is agent-editable, so its url: is checked: a PR on this worktree's origin, as the gate's repo row does.
  const origin = await deps.run("git", ["-C", dir, "remote", "get-url", "origin"]);
  const slug = origin.code === 0 ? originSlug(origin.stdout) : null;
  if (!slug || slug.toLowerCase() !== prOfUrl(url)?.repo.toLowerCase())
    return refuse(`${url} is not a PR on ${f.dir}'s origin (${slug ?? "origin unreadable"})`);
  const read = await reviewThreads(url, deps);
  if (typeof read === "string") return refuse(`review threads unread: ${read}`);
  // ...and from the workspace's own branch: a fork can have one of the same name (SW-1733).
  const ours =
    read.branch === String(f.fm["branch"] ?? "") &&
    isOwnBranch(read.branch, own, all) &&
    !read.fork;
  if (!ours)
    return refuse(
      `${url} is on ${read.fork ? "a fork's " : ""}${read.branch || "no branch"}, not this workspace's own ${own} branch`,
    );
  const t = read.threads.find((x) => x.id === id);
  if (!t) return refuse(`${id} is not a review thread on ${url}`);
  if (t.isResolved) return refuse(`${t.url} is already resolved`);
  // Checked before the reply, so a retry after `gh auth refresh` doesn't post it twice.
  if (t.viewerCanResolve === false && !("ask" in verdict))
    return refuse(SCOPE_HINT(String(f.fm["repo"] ?? "")));
  if ("fixed" in verdict || "outdated" in verdict) {
    // A head someone else pushed isn't local: git show would then fail as if the file were gone.
    const has = await deps.run("git", ["-C", dir, "cat-file", "-e", `${read.head}^{commit}`]);
    if (has.code !== 0)
      return refuse(
        `the PR head ${read.head.slice(0, 7)} is not in ${repoRel(ws, f.dir)}: git -C ${repoRel(ws, f.dir)} fetch origin ${read.branch}, then run this again`,
      );
  }

  let body: string;
  if ("fixed" in verdict) {
    const sha = verdict.fixed.trim();
    if (!/^[0-9a-f]{7,40}$/.test(sha)) return refuse(`${sha} is not a commit SHA`);
    const on = await deps.run("git", ["-C", dir, "merge-base", "--is-ancestor", sha, read.head]);
    if (on.code !== 0)
      return refuse(`${sha} is not on the PR head ${read.head.slice(0, 7)}: push the fix first`);
    body = `Fixed in ${sha}.`;
  } else if ("outdated" in verdict) {
    if (!t.isOutdated) return refuse(`${t.url} is not outdated: use --fixed or --declined`);
    // The re-check: the line the comment pointed at must be gone from the file at the PR head.
    const line = (t.diffHunk.split("\n").at(-1) ?? "").replace(/^[+ ]/, "").trim();
    const file = await deps.run("git", ["-C", dir, "show", `${read.head}:${t.path}`]);
    if (file.code === 0 && (!line || file.stdout.includes(line)))
      return refuse(`the line ${t.url} points at is still in ${t.path}: use --fixed or --declined`);
    body = `Outdated: ${verdict.outdated.trim()}`;
  } else
    body =
      "declined" in verdict ? `Not changing this: ${verdict.declined.trim()}` : verdict.ask.trim();

  const footer = `\n\n🤖 ${OWN_FOOTER}(https://claude.com/claude-code) via werkmeister pr thread`;
  const reply = await deps.run("gh", [
    "api",
    "graphql",
    "-f",
    `id=${id}`,
    "-f",
    `b=${body}${footer}`,
    "-f",
    "query=mutation($id:ID!,$b:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$b}){comment{url}}}",
  ]);
  const failed = (step: string, r: { stderr: string; stdout: string }) => {
    const err = (r.stderr || r.stdout).trim();
    return {
      ok: false,
      lines: [
        `${f.stem}: ${step} failed: ${err}`,
        ...(FORBIDDEN.test(err) ? [SCOPE_HINT(String(f.fm["repo"] ?? ""))] : []),
      ],
    };
  };
  if (reply.code !== 0) return failed("reply", reply);
  if ("ask" in verdict) {
    const kept = reviewAsks(f).filter((a) => a.id !== id);
    // One line, and no `---`: updateNoteStatus ends the frontmatter at the first `---` anywhere.
    const text = verdict.ask.trim().replace(/\s+/g, " ").replace(/-{3,}/g, "—");
    const asks = [...kept, { id, url: t.url, text }];
    const swapped = strayFile(ws, f);
    if (swapped)
      return {
        ok: false,
        lines: [`${f.stem}: asked on ${t.url}, but not listed for /check-in: ${swapped}`],
      };
    writePrFields(f, { review_asks: asks.map((a) => `${a.id} ${a.url} ${a.text}`).join("\n") });
    return { ok: true, lines: [`${f.stem}: asked on ${t.url}; left open for /check-in`] };
  }
  const resolve = await deps.run("gh", [
    "api",
    "graphql",
    "-f",
    `id=${id}`,
    "-f",
    "query=mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}",
  ]);
  if (resolve.code !== 0) return failed("resolve", resolve);
  return { ok: true, lines: [`${f.stem}: replied and resolved ${t.url}`] };
}

/** The events on an open PR that its `notified_*` fields haven't claimed, and the fields that claim them. */
async function wakeEvents(
  ws: string,
  f: PrFile,
  view: PrView,
  deps: Deps,
): Promise<{
  events: WakeEvent[];
  claim: Record<string, string | undefined>;
  lines: string[];
  /** `review_asks` ids whose thread now reads resolved: dropped at write time, so an ask added meanwhile stays. */
  resolvedAsks: string[];
}> {
  const events: WakeEvent[] = [];
  const claim: Record<string, string | undefined> = {};
  const lines: string[] = [];
  const repo = String(f.fm["repo"] ?? "");

  const head = view.headRefOid ?? "";
  const [seenSha, seenNames = ""] = reason(f.fm["notified_checks"]).split(": ");
  const announced = new Set(seenSha === head ? seenNames.split(", ").filter(Boolean) : []);
  const failing = (view.statusCheckRollup ?? []).filter((c) =>
    c.__typename === "StatusContext"
      ? FAILED_STATUS.has(c.state ?? "")
      : FAILED_RUN.has(c.conclusion ?? ""),
  );
  for (const c of failing) {
    const name = c.name ?? c.context ?? "";
    if (!name || announced.has(name)) continue;
    announced.add(name);
    const link = c.detailsUrl ?? c.targetUrl ?? "";
    const job = /\/actions\/runs\/\d+\/job\/(\d+)/.exec(link)?.[1];
    // The second: while other jobs of the run still go, `run view` has no log, but the finished job's own is there (SW-1746).
    const reads = [
      ["run", "view", "--job", job ?? "", "--log-failed", "--repo", repo],
      ["api", `repos/${repo}/actions/jobs/${job}/logs`],
    ];
    let cause = "";
    for (const read of job ? reads : []) {
      const log = await deps.run("gh", read);
      cause = log.code === 0 ? failureExcerpt(log.stdout) : "";
      if (cause) break;
    }
    events.push({ kind: "check", name, cause: cause || `see ${link}` });
  }
  if (events.length) claim["notified_checks"] = `${head}: ${[...announced].sort().join(", ")}`;

  // Queue runs sit on gh-readonly-queue/<base>/pr-<N>-<sha>, never in the head's rollup (SW-454).
  // shortcut: the newest 30 merge_group runs; a busy queue can push the PR's out, page if that shows up.
  const queue = await deps.run("gh", [
    "run",
    "list",
    "--repo",
    repo,
    "--event",
    "merge_group",
    "--json",
    "databaseId,headBranch,headSha,conclusion,workflowName,url",
    "-L",
    "30",
  ]);
  if (queue.code !== 0) lines.push(`${f.stem}: merge queue runs unread — ${queue.stderr.trim()}`);
  const prefix = `gh-readonly-queue/${view.baseRefName ?? String(f.fm["base"] ?? "main")}/pr-${view.number}-`;
  const runs =
    queue.code === 0
      ? (
          JSON.parse(queue.stdout || "[]") as Array<{
            databaseId?: number;
            headBranch?: string;
            headSha?: string;
            conclusion?: string;
            workflowName?: string;
            url?: string;
          }>
        ).filter((r) => r.headBranch?.startsWith(prefix))
      : [];
  // One queue entry can run several merge_group workflows: judge them all, on its commit.
  const entry = runs[0]?.headSha ?? "";
  if (entry && entry !== reason(f.fm["notified_queue"])) {
    // gh run list spells conclusions in lower case; the rollup in upper.
    const failed = runs.filter(
      (r) => r.headSha === entry && FAILED_RUN.has((r.conclusion ?? "").toUpperCase()),
    );
    for (const r of failed) {
      const id = String(r.databaseId ?? "");
      const log = await deps.run("gh", ["run", "view", id, "--log-failed", "--repo", repo]);
      const cause = log.code === 0 ? failureExcerpt(log.stdout) : "";
      events.push({
        kind: "check",
        name: `merge queue (${r.workflowName ?? "CI"})`,
        cause: cause || `see ${r.url}`,
      });
    }
    if (failed.length) claim["notified_queue"] = entry;
  }

  const inline = await deps.run("gh", [
    "api",
    `repos/${repo}/pulls/${view.number}/comments`,
    "--paginate",
  ]);
  if (inline.code !== 0)
    lines.push(`${f.stem}: inline review comments unread — ${inline.stderr.trim()}`);
  const fullOf = (list: "reviews" | "comments", id = "") =>
    `gh pr view ${f.fm["url"]} --json ${list} --jq '.${list}[] | select(.id == "${id}") | .body'`;
  const items = [
    ...(view.reviews ?? [])
      .filter((r) => r.state === "CHANGES_REQUESTED" || (r.state === "COMMENTED" && r.body?.trim()))
      .map((r) => ({
        at: r.submittedAt ?? "",
        body: r.body ?? "",
        quote: quoteOf(r.author?.login, r.body || "requested changes", fullOf("reviews", r.id)),
      })),
    ...(view.comments ?? []).map((c) => ({
      at: c.createdAt ?? "",
      body: c.body ?? "",
      quote: quoteOf(c.author?.login, c.body ?? "", fullOf("comments", c.id)),
    })),
    ...(inline.code === 0
      ? (JSON.parse(inline.stdout || "[]") as Array<{
          id?: number;
          user?: { login?: string };
          body?: string;
          path?: string;
          line?: number | null;
          created_at?: string;
        }>)
      : []
    ).map((c) => ({
      at: c.created_at ?? "",
      body: c.body ?? "",
      quote: quoteOf(
        c.user?.login,
        c.body ?? "",
        `gh api repos/${repo}/pulls/comments/${c.id} --jq .body`,
        `${c.path}${c.line ? `:${c.line}` : ""}`,
      ),
    })),
  ]
    .filter(
      (i) =>
        i.at &&
        !i.body.includes(OWN_FOOTER) &&
        !QUIET_MARKERS.some((marker) => i.body.startsWith(marker)),
    )
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const newest = items.at(-1)?.at;
  const since = reason(f.fm["notified_review"]);
  const fresh = since ? items.filter((i) => Date.parse(i.at) > Date.parse(since)) : [];
  const asks = reviewAsks(f);
  const threads =
    fresh.length || asks.length ? await reviewThreads(String(f.fm["url"] ?? ""), deps) : null;
  if (typeof threads === "string") lines.push(`${f.stem}: review threads unread — ${threads}`);
  const read = threads && typeof threads !== "string" ? threads.threads : null;
  // A question the person answered on GitHub, or that the session resolved since, stops being a check-in item.
  const resolvedAsks = read
    ? asks.filter((a) => read.some((t) => t.id === a.id && t.isResolved)).map((a) => a.id)
    : [];
  // A PR opened before SW-160 has no mark: its old comments are history, not news.
  if (!since) claim["notified_review"] = newest ?? new Date().toISOString();
  else if (fresh.length) {
    const shown = fresh.slice(0, 3).map((i) => i.quote);
    if (fresh.length > 3) shown.push(`… and ${fresh.length - 3} more`);
    const open = read?.filter((t) => !t.isResolved) ?? [];
    events.push({
      kind: "review",
      quote: shown.join("\n"),
      repo: f.dir,
      ...(open.length && { threads: open }),
    });
    claim["notified_review"] = newest;
  }

  const flagged = reason(f.fm["notified_conflict"]) === "true";
  // A conflict flagged before SW-890 has no conflict_head: wake again so `pr push` has one.
  const headless = !reason(f.fm["conflict_head"]) && !!view.headRefOid;
  if (view.mergeable === "CONFLICTING" && (!flagged || headless)) {
    const base = view.baseRefName ?? String(f.fm["base"] ?? "main");
    const dir = repoDir(ws, f.dir);
    const fetched = await fetchBase(dir, base, deps);
    const log =
      fetched.code === 0
        ? await deps.run("git", ["-C", dir, "log", "--oneline", "-10", `HEAD..origin/${base}`])
        : null;
    events.push({
      kind: "conflict",
      base,
      moved: log?.code === 0 ? log.stdout.trim() : "",
      dir,
      branch: String(f.fm["branch"] ?? ""),
      head: view.headRefOid ?? "",
    });
    claim["notified_conflict"] = "true";
    // SW-890: `pr push` leases on the head the wake saw, not on whatever the agent fetched since.
    claim["conflict_head"] = view.headRefOid || undefined;
  } else if (view.mergeable === "MERGEABLE" && flagged) {
    // conflict_head stays: the rebase makes it mergeable before a re-push; a stale head only refuses.
    claim["notified_conflict"] = undefined;
  }

  // Each new head this wake asks for is a new SHA, so once per head alone would push forever while CI can't start:
  // the second head without CI goes to the person (`<sha> retried`), then nothing until CI runs again.
  const [noCiHead, retried] = reason(f.fm["notified_no_ci"]).split(" ");
  if (noCiHead && view.statusCheckRollup?.length) claim["notified_no_ci"] = undefined;
  else if (noCiHead !== head && !retried) {
    const dir = repoDir(ws, f.dir);
    // A failed read is already in this pass's status lines; unclaimed, the next pass asks again.
    const noCi = await ciNeverStarted(dir, f, view, deps.run);
    if (noCi && typeof noCi !== "string") {
      const base = view.baseRefName ?? "main";
      events.push({ kind: "no-ci", ...noCi, dir, base, retried: !!noCiHead });
      claim["notified_no_ci"] = noCiHead ? `${head} retried` : head;
    }
  }

  return { events, claim, lines, resolvedAsks };
}

const LOCK_BUSY = "another PR watch pass is running";

function takeLock(file: string): boolean {
  for (let i = 0; i < 2; i++) {
    try {
      fs.closeSync(fs.openSync(file, "wx"));
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        // A pass that died holding it would block every later one.
        if (Date.now() - fs.statSync(file).mtimeMs < LOCK_STALE_MS) return false;
        fs.rmSync(file, { force: true });
      } catch {
        /* released meanwhile: try again */
      }
    }
  }
  return false;
}

/**
 * Refresh every workspace's callback PRs and claim the messages their status changes owe.
 * The claim (`notified`, or dropping the callback once settled) is written before delivery,
 * so a failed delivery is lost rather than sent twice. Without `desktop`, callbacks with a
 * `host_session` are left for the mod, which alone can reach the desktop app.
 */
export async function claimCallbacks(
  workspaces: string[],
  opts: { desktop: boolean },
  deps: Deps = defaultDeps(),
  lockFile = path.join(sandboxHome(), "pr-callbacks.lock"),
): Promise<{ claimed: PrCallback[]; lines: string[] }> {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  if (!takeLock(lockFile)) return { claimed: [], lines: [LOCK_BUSY] };
  const claimed: PrCallback[] = [];
  const lines: string[] = [];
  try {
    for (const ws of workspaces) {
      const callbacks = () => {
        try {
          return readPrFiles(ws).filter(
            (f) => f.fm["session"] && (opts.desktop || !f.fm["host_session"]),
          );
        } catch {
          return []; // a malformed PR file: the gate and `pr status` report it
        }
      };
      const before = callbacks();
      if (!before.length) continue;
      let views = new Map<string, PrView>();
      if (before.some((f) => statusOf(f) === "open" || statusOf(f) === "merged")) {
        const refreshed = await refreshPrStatus(ws, deps);
        views = refreshed.views;
        for (const l of refreshed.lines) lines.push(`${path.basename(ws)}/${l}`);
      }
      const changed: string[] = [];
      for (const f of callbacks()) {
        const status = statusOf(f);
        const url = String(f.fm["url"] ?? "");
        const session = String(f.fm["session"]);
        const sessionDir = reason(f.fm["session_cwd"]) || null;
        const hostSession = reason(f.fm["host_session"]) || null;
        // A headless turn would fork a session in use: hand the message to its hooks instead (SW-418).
        const held = async () => {
          if (hostSession || !(await deps.sessionBusy(ws, session, sessionDir))) return false;
          lines.push(`${f.dir}: wake held, session ${session} in use`);
          // Only an open session fires hooks; one closed in the last minutes stays unclaimed for a headless pass.
          if (!liveSessions(ws).some((s) => s.sessionId === session)) return "wait";
          writeWakeNudge(ws, session, message as string);
          return true;
        };
        let nudged = false;
        let message: string | null;
        let fields: Record<string, string | undefined>;
        if (status !== (reason(f.fm["notified"]) || "open")) {
          message = callbackMessage(status, url, reason(f.fm["release"]) || undefined);
          const h = message ? await held() : false;
          if (h === "wait") continue;
          nudged = h;
          fields = SETTLED.has(status)
            ? {
                session: undefined,
                session_cwd: undefined,
                host_session: undefined,
                notified: undefined,
                notified_checks: undefined,
                notified_queue: undefined,
                notified_review: undefined,
                notified_conflict: undefined,
                notified_no_ci: undefined,
                fixing: undefined,
                conflict_head: undefined,
                // A settled PR's open questions can no longer be acted on (SW-1458).
                review_asks: undefined,
              }
            : { notified: status };
        } else {
          const view = views.get(f.path);
          if (status !== "open" || !view) continue;
          const wake = await wakeEvents(ws, f, view, deps);
          lines.push(...wake.lines.map((l) => `${path.basename(ws)}/${l}`));
          message = wake.events.length ? wakeMessage(url, wake.events) : null;
          const h = message ? await held() : false;
          if (h === "wait") continue;
          nudged = h;
          fields = wake.claim;
          if (wake.resolvedAsks.length) {
            // Re-read: a `pr thread --ask` during this pass's GitHub reads must not be written over.
            const now = reviewAsks(parsePrFile(f.path)).filter(
              (a) => !wake.resolvedAsks.includes(a.id),
            );
            fields.review_asks =
              now.map((a) => `${a.id} ${a.url} ${a.text}`).join("\n") || undefined;
          }
          if (!Object.keys(fields).length) continue;
        }
        if (message && !nudged)
          claimed.push({ ws, dir: f.dir, url, session, sessionDir, hostSession, message });
        writePrFields(f, fields);
        changed.push(path.relative(ws, f.path));
      }
      if (changed.length)
        lines.push((await deps.commitRecord(ws, "chore: record PR callback", changed)).message);
    }
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
  return { claimed, lines };
}

/**
 * Check-in's freshness pass (SW-65): ship merged PR files by `pr status`'s release-tag rule,
 * without `gh`. Skipped while a callback pass holds the lock — it is refreshing them already.
 */
export async function shipMerged(
  workspaces: string[],
  deps?: Deps,
  lockFile = path.join(sandboxHome(), "pr-callbacks.lock"),
): Promise<string[]> {
  const due = workspaces.filter((ws) => {
    try {
      return readPrFiles(ws).some((f) => statusOf(f) === "merged");
    } catch {
      return false; // a malformed PR file: the gate and `pr status` report it
    }
  });
  if (!due.length) return [];
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  if (!takeLock(lockFile)) return [LOCK_BUSY];
  const lines: string[] = [];
  try {
    const d = deps ?? defaultDeps();
    for (const ws of due)
      for (const l of (await refreshPrStatus(ws, d, { gh: false })).lines)
        lines.push(`${path.basename(ws)}/${l}`);
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
  return lines;
}

/**
 * Resume a terminal session headlessly with its message, and wait for the turn. Nobody is there to
 * approve, so it gets the workspace's autonomous rules (SW-313); returns the calls it was refused.
 */
export async function deliverHeadless(cb: PrCallback): Promise<string[]> {
  const name = path.basename(cb.ws);
  const dir = cb.sessionDir ?? (await sessionStartDir(cb.ws, cb.session)) ?? cb.ws;
  // sendToClaudeSession falls back to the newest session for an unknown id; a callback reaches its own or none.
  if ((await resolveSessionSource(name, cb.session, dir)).sessionId !== cb.session)
    throw new WorkspaceError(`session ${cb.session} is gone`);
  const { result } = await sendToClaudeSession(name, cb.message, cb.session, dir, {
    unattended: cb.ws,
    wait: true,
  });
  return result?.denied ?? [];
}

/**
 * Uncommitted edits or commits on no remote in *dir*. A refused call the agent retried in an allowed
 * form (Claude Code's own `cd … && git` and shell-operator checks outrank allow rules) leaves neither.
 */
async function fixLeftBehind(dir: string, deps: Deps): Promise<boolean> {
  const status = await deps.run("git", ["-C", dir, "status", "--porcelain"]);
  const unpushed = await deps.run("git", ["-C", dir, "rev-list", "HEAD", "--not", "--remotes"]);
  return (
    status.code !== 0 || !!status.stdout.trim() || unpushed.code !== 0 || !!unpushed.stdout.trim()
  );
}

/**
 * Makes one pass over every workspace's open pull requests, the same pass
 * `werkmeister pr watch` makes, and wakes the Claude sessions that opened them
 * when a PR needs work (a failing check, a conflict, a review). Runs in-process
 * and calls `gh`. It has side effects: it resumes those sessions headless with a
 * message, and, unless `repo` is given, stops the containers of workspaces that
 * have sat idle. It never merges a PR and never closes out a workspace.
 *
 * @param opts - `desktop: true` returns the messages meant for sessions open in
 * the Claude desktop app instead of leaving them; `repo` (`owner/name`) limits
 * the pass to workspaces with a PR in that repo.
 * @param deps - The services it uses; leave it at its default.
 * @param send - How a message reaches a session; leave it at its default.
 * @param idleLock - The lock file that keeps two idle-stop passes apart; leave it at its default.
 * @returns `ok` (always true), `lines` (what the pass did, one line per event),
 * and `desktop` (with `desktop: true`, each message to send: its `ws`, `session`, `url` and `message`).
 * @throws Error when `repo` is given and another pass is already running.
 *
 * @example
 * ```ts
 * import { watchPrs } from "werkmeister-core/sdk";
 *
 * const { lines } = await watchPrs({ desktop: false });
 * for (const line of lines) console.log(line);
 * ```
 */
export async function watchPrs(
  opts: { desktop: boolean; repo?: string },
  deps: Deps = defaultDeps(),
  send: (cb: PrCallback) => Promise<string[] | void> = deliverHeadless,
  idleLock = path.join(sandboxHome(), "idle-stop.lock"),
): Promise<{
  /** Always true: a failing workspace is reported in `lines`, not here. */
  ok: boolean;
  /** What the pass did, one line per event. */
  lines: string[];
  /** With `desktop: true`, the messages for the caller to send to Desktop sessions. */
  desktop: PrCallback[];
}> {
  const { workspaces } = await listWorkspaces();
  let paths = workspaces.map((w) => w.path);
  // A pushed GitHub event (SW-583) names its repo; GitHub's full_name case can differ from the PR file's.
  const repo = opts.repo?.toLowerCase();
  if (repo) {
    const hasRepo = (ws: string) => {
      // One workspace's broken PR file must not stop every repo's events (claimCallbacks skips it too).
      try {
        return readPrFiles(ws).some((f) => String(f.fm.repo ?? "").toLowerCase() === repo);
      } catch {
        return false;
      }
    };
    paths = paths.filter(hasRepo);
    if (!paths.length)
      return {
        ok: true,
        lines: [`github ingest: no workspace has a PR for ${opts.repo}; ignored`],
        desktop: [],
      };
  }
  const { claimed, lines } = await claimCallbacks(paths, opts, deps);
  // A pushed event acted on by no pass would wait for the next scheduled one: throw, so SQS redelivers it.
  if (repo && lines[0] === LOCK_BUSY)
    throw new Error(`${LOCK_BUSY}; ${opts.repo} left for redelivery`);
  const desktop: PrCallback[] = [];
  for (const cb of claimed) {
    if (cb.hostSession) {
      desktop.push(cb);
      continue;
    }
    try {
      const denied = (await send(cb)) ?? [];
      lines.push(`${cb.dir}: resumed session ${cb.session}: ${cb.message}`);
      if (denied.length && (await fixLeftBehind(path.join(cb.ws, cb.dir), deps))) {
        const blocked = `auto-fix blocked: needs approval — ${denied.join("; ")}`;
        lines.push(`${cb.dir}: ${blocked}`);
        raiseNotice(cb.ws, `autofix-${cb.dir}`, {
          what: blocked,
          action: "Approve the refused calls, or run them yourself",
          url: cb.url,
        });
      } else {
        clearNotice(cb.ws, `autofix-${cb.dir}`);
        if (denied.length)
          lines.push(
            `${cb.dir}: auto-fix: ${denied.length} calls refused and retried — ${denied.join("; ")}`,
          );
      }
    } catch (e) {
      lines.push(`${cb.dir}: could not resume session ${cb.session}: ${(e as Error).message}`);
    }
  }
  // A pushed pass is for one repo; reaping every workspace stays with the scheduled pass.
  if (repo) {
    if (!opts.desktop && paths.some((ws) => hasDesktopCallback(ws, repo))) {
      // SW-272: only the mod inside the desktop app reaches these sessions; leave it a stamp.
      try {
        if (writePushStamp(opts.repo as string))
          lines.push(`github ingest: desktop pass owed for ${opts.repo}`);
      } catch (e) {
        // The terminal side is done: a throw here would make SQS redeliver an event already handled.
        lines.push(`github ingest: could not leave a desktop stamp: ${(e as Error).message}`);
      }
    }
    return { ok: true, lines, desktop };
  }
  // Its own lock: every desktop session's timer runs this pass, and two reapers would race compose.
  fs.mkdirSync(path.dirname(idleLock), { recursive: true });
  if (takeLock(idleLock)) {
    try {
      lines.push(...(await deps.reapIdle()).lines);
    } finally {
      fs.rmSync(idleLock, { force: true });
    }
  } else lines.push("another idle-stop pass is running");
  return { ok: true, lines, desktop };
}

// GitHub's owner/name charset; owners have no `_`, so `__` splits a stamp name unambiguously.
const GITHUB_REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const CLAIMED = ".claimed-";
const PARTIAL = ".tmp-";
// A stamp claim left this long belongs to a mod child that was killed mid-pass.
const LEFTOVER_MS = 10 * 60_000;

/**
 * The folder where a pushed GitHub event leaves one stamp per repo for the desktop
 * sessions: only the werkmeister mod inside the Claude desktop app can message them.
 * A file there with no `.claimed-` or `.tmp-` in its name means {@link watchPushedPrs}
 * has a pass to run.
 *
 * @returns The folder's path, under `~/.werkmeister`. It may not exist yet.
 *
 * @example
 * ```ts
 * import { readdirSync } from "node:fs";
 * import { prPushDir } from "werkmeister-core/sdk";
 *
 * const owed = readdirSync(prPushDir()).filter((n) => !/\.(claimed|tmp)-/.test(n));
 * console.log(owed);
 * ```
 */
export function prPushDir(): string {
  return path.join(sandboxHome(), "pr-push");
}

function hasDesktopCallback(ws: string, repo: string): boolean {
  try {
    return readPrFiles(ws).some(
      (f) =>
        String(f.fm.repo ?? "").toLowerCase() === repo && f.fm["session"] && f.fm["host_session"],
    );
  } catch {
    return false; // a malformed PR file: the gate and `pr status` report it
  }
}

/** Writes `repo`'s stamp; false, writing nothing, for a repo name GitHub could not have sent. */
function writePushStamp(repo: string): boolean {
  if (!GITHUB_REPO.test(repo)) return false;
  const dir = prPushDir();
  fs.mkdirSync(dir, { recursive: true });
  const stamp = path.join(dir, repo.toLowerCase().replace("/", "__"));
  // Renamed into place, so a session listing the folder never takes half a file.
  const partial = `${stamp}${PARTIAL}${process.pid}`;
  fs.writeFileSync(partial, repo);
  fs.renameSync(partial, stamp);
  return true;
}

/**
 * Runs the desktop pass for each repo a pushed GitHub event left a stamp for, the pass the
 * werkmeister mod otherwise runs every 10 minutes. Each stamp is claimed by renaming it, so
 * of several desktop sessions checking at once exactly one runs the pass for it.
 *
 * @param deps - The services it uses; leave it at its default.
 * @param send - How a message reaches a terminal session; leave it at its default.
 * @returns `ok` (always true), `lines` (what the passes did) and `desktop` (each message
 * for the caller to send to a desktop session), as {@link watchPrs} returns them.
 *
 * @example
 * ```ts
 * import { watchPushedPrs } from "werkmeister-core/sdk";
 *
 * const { desktop } = await watchPushedPrs();
 * for (const cb of desktop) console.log(cb.hostSession, cb.message);
 * ```
 */
export async function watchPushedPrs(
  deps: Deps = defaultDeps(),
  send: (cb: PrCallback) => Promise<string[] | void> = deliverHeadless,
): Promise<{
  /** Always true: a failing pass is reported in `lines`, not here. */
  ok: boolean;
  /** What the passes did, one line per event. */
  lines: string[];
  /** The messages for the caller to send to desktop sessions. */
  desktop: PrCallback[];
}> {
  const lines: string[] = [];
  const desktop: PrCallback[] = [];
  const dir = prPushDir();
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return { ok: true, lines, desktop }; // no event pushed yet
  }
  for (const name of names) {
    const file = path.join(dir, name);
    if (name.includes(CLAIMED) || name.includes(PARTIAL)) {
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > LEFTOVER_MS) fs.rmSync(file, { force: true });
      } catch {
        /* taken meanwhile */
      }
      continue;
    }
    const claimed = `${file}${CLAIMED}${process.pid}`;
    try {
      fs.renameSync(file, claimed);
    } catch {
      continue; // another session took it
    }
    try {
      // A rename keeps the stamp's mtime: restart it, or a stamp older than LEFTOVER_MS is swept mid-pass.
      const now = new Date();
      fs.utimesSync(claimed, now, now);
      const repo = fs.readFileSync(claimed, "utf8").trim();
      // An empty repo would make this the scheduled pass, reaper and all.
      if (!GITHUB_REPO.test(repo)) {
        fs.rmSync(claimed, { force: true });
        continue;
      }
      const r = await watchPrs({ desktop: true, repo }, deps, send);
      lines.push(...r.lines);
      desktop.push(...r.desktop);
      fs.rmSync(claimed, { force: true });
    } catch (e) {
      lines.push((e as Error).message);
      // Put it back for the next check, unless a newer event already left a fresh stamp.
      try {
        if (fs.existsSync(file)) fs.rmSync(claimed, { force: true });
        else fs.renameSync(claimed, file);
      } catch {
        /* swept meanwhile: the next event leaves a new stamp, and the 10-minute pass covers it */
      }
    }
  }
  return { ok: true, lines, desktop };
}

/**
 * Records work that landed outside the workspace, so the workspace can be
 * closed out: the same as `werkmeister pr adopt`. Give `pr` to adopt an open or
 * merged GitHub PR (it writes a PR file from `gh pr view`, then refreshes its
 * status); give `noPr` with a reason when the fix is already on the base branch
 * and there is no PR. Runs in-process, calls `gh` and `git`, and commits the
 * new PR file to the workspace record.
 *
 * @param ws - The workspace folder's absolute path, e.g. from {@link resolveWorkspaceDir}.
 * @param opts - `pr`: a PR number or URL. `noPr`: why there is no PR.
 *   `repo`: the code worktree it belongs to; needed when the workspace has
 *   more than one.
 * @param deps - The services it uses; leave it at its default.
 * @returns `ok` (always true) and `lines`, the report to print.
 * @throws {@link WorkspaceError} when neither `pr` nor a non-empty `noPr` is
 *   given, the repo is ambiguous, the PR is closed unmerged or already tracked,
 *   its PR file already exists, or `gh pr view` fails.
 *
 * @example
 * ```ts
 * import { adoptPr, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const ws = await resolveWorkspaceDir("my-workspace");
 * const { lines } = await adoptPr(ws, { pr: "https://github.com/acme/api/pull/42" });
 * console.log(lines.join("\n"));
 * ```
 */
export async function adoptPr(
  ws: string,
  opts: { pr?: string; noPr?: string; repo?: string },
  deps: Deps = defaultDeps(),
): Promise<{
  /** Always true: failures throw WorkspaceError. */
  ok: boolean;
  /** The report to print. */
  lines: string[];
}> {
  const dir = prFileDir(ws);
  if (!dir) throw new WorkspaceError("This workspace has no stage to hold a PR file.");
  let repo = opts.repo;
  if (!repo) {
    const wts = await listRepoWorktrees(ws);
    if (wts.length !== 1)
      throw new WorkspaceError(
        `Name the repo — this workspace has ${wts.map((w) => w.repo).join(", ") || "no code worktree"}.`,
      );
    repo = wts[0].repo;
  }
  let file = path.join(dir, `pr-${repo}.md`);
  const taken = () => {
    if (fs.existsSync(file))
      throw new WorkspaceError(`${file} already exists — remove it first to adopt.`);
  };

  let fm: Record<string, unknown>;
  let title: string;
  let unopened: PrFile | null = null;
  if (opts.noPr !== undefined) {
    if (!opts.noPr.trim()) throw new WorkspaceError("--no-pr needs a reason.");
    taken();
    fm = { status: "closed", reason: opts.noPr.trim(), adopted: true };
    title = "No PR: the fix is already on base";
  } else {
    if (!opts.pr) throw new WorkspaceError("Give a PR number or URL, or --no-pr <reason>.");
    const v = await deps.run(
      "gh",
      [
        "pr",
        "view",
        opts.pr,
        "--json",
        "url,headRefName,baseRefName,title,state,isDraft,mergeCommit,files",
      ],
      repoDir(ws, repo),
    );
    if (v.code !== 0) throw new WorkspaceError(`gh pr view ${opts.pr} failed — ${v.stderr.trim()}`);
    const pr = JSON.parse(v.stdout) as PrView & {
      url: string;
      headRefName: string;
      baseRefName: string;
      title: string;
      state: string;
      isDraft?: boolean;
    };
    if (pr.state !== "MERGED" && pr.state !== "OPEN")
      throw new WorkspaceError(
        `${pr.url} is ${pr.state}, not merged — use --no-pr <reason> if the fix landed another way.`,
      );
    const tracked = readPrFiles(ws).find((f) => f.fm["url"] === pr.url);
    if (tracked)
      throw new WorkspaceError(`${pr.url} is already tracked in ${path.basename(tracked.path)}.`);
    const merged = pr.state === "MERGED";
    const existing = fs.existsSync(file) ? parsePrFile(file) : null;
    // SW-735: a PR file never opened (no url) is this PR's record: fill in its fields, keep its body.
    if (existing && !existing.fm["url"]) unopened = existing;
    // The worktree's first PR file is taken: adopt as a follow-up named by PR number (SW-103).
    const followUp = Boolean(existing) && !unopened;
    if (followUp) file = path.join(dir, `pr-${repo}-${/\/pull\/(\d+)/.exec(pr.url)?.[1]}.md`);
    if (!unopened) taken();
    fm = {
      ...(followUp ? { worktree: repo } : {}),
      repo: /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pr.url)?.[1] ?? "",
      branch: pr.headRefName,
      base: pr.baseRefName,
      status: merged ? "merged" : "open",
      url: pr.url,
      ...(merged ? { merge_sha: pr.mergeCommit?.oid ?? "" } : {}),
      ...(merged && touchesFragment(pr) ? { registry_sync: "pending" } : {}),
      ...(!merged && pr.isDraft
        ? { hold: String(unopened?.fm["hold"] ?? "").trim() || DRAFT_HOLD }
        : {}),
      adopted: true,
    };
    title = pr.title;
  }
  // Through the YAML library: a hand-written `release: @scope/pkg@1.0` is invalid YAML.
  if (unopened) writePrFields(unopened, fm as Record<string, string>);
  else
    fs.writeFileSync(
      file,
      `---\n${YAML.stringify(fm)}---\n# ${title}\n\nAdopted with \`werkmeister pr adopt\`: the work landed outside this workspace.\n`,
    );
  const lines = [`${path.basename(file, ".md").replace(/^pr-/, "")}: adopted as ${fm["status"]}`];
  if (fm["hold"]) lines.push(draftLine(String(fm["url"])));
  if (fm["status"] !== "closed") lines.push(...(await refreshPrStatus(ws, deps)).lines);
  // No-op when refreshPrStatus already committed it.
  lines.push((await deps.commitRecord(ws, "chore: adopt PR", [path.relative(ws, file)])).message);
  return { ok: true, lines };
}

/**
 * Starts a follow-up PR for code written after a worktree's PR merged, the same
 * as `werkmeister pr new <worktree> --slug <slug>`. Creates a fresh branch
 * `<branch>-<slug>` from the base branch (a squash-merged branch's commits are
 * not on base) and writes a draft `pr-<worktree>-<slug>.md` for you to fill in.
 * Runs in-process, calls `git` in the worktree, and commits the new PR file to
 * the workspace record.
 *
 * @param ws - The workspace folder's absolute path, e.g. from {@link resolveWorkspaceDir}.
 * @param worktree - The code worktree's folder name.
 * @param slug - A short name for the follow-up: lowercase letters, digits and dashes.
 * @param deps - The services it uses; leave it at its default.
 * @returns `ok` (always true) and `lines`, the report to print.
 * @throws {@link WorkspaceError} when the slug is invalid, the worktree has no
 *   PR yet or one not yet merged, the file already exists, the worktree has
 *   uncommitted changes, or a `git` step fails.
 *
 * @example
 * ```ts
 * import { newPr, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const ws = await resolveWorkspaceDir("my-workspace");
 * const { lines } = await newPr(ws, "api", "retry-fix");
 * console.log(lines.join("\n"));
 * ```
 */
export async function newPr(
  ws: string,
  worktree: string,
  slug: string,
  deps: Deps = defaultDeps(),
): Promise<{
  /** Always true: failures throw WorkspaceError. */
  ok: boolean;
  /** The report to print. */
  lines: string[];
}> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug))
    throw new WorkspaceError("--slug: lowercase letters, digits and dashes.");
  const dir = prFileDir(ws);
  if (!dir) throw new WorkspaceError("This workspace has no stage to hold a PR file.");
  const mine = readPrFiles(ws).filter((f) => f.dir === worktree);
  if (!mine.length)
    throw new WorkspaceError(
      `No PR file for ${worktree} yet — the first PR is pr-${worktree}.md (format: ${prRulesPath(ws)}).`,
    );
  const live = mine.filter((f) => !PAST_MERGE.has(statusOf(f)));
  if (live.length)
    throw new WorkspaceError(
      `${worktree} still has ${live.map((f) => `${f.stem} (${statusOf(f)})`).join(", ")} — the worktree holds one branch at a time; finish or close that PR first.${
        live.some((f) => statusOf(f) !== "draft")
          ? " If it has merged, run werkmeister pr status first to record it."
          : ""
      }`,
    );
  const file = path.join(dir, `pr-${worktree}-${slug}.md`);
  if (fs.existsSync(file)) throw new WorkspaceError(`${file} already exists.`);
  const wt = repoDir(ws, worktree);
  const prev = mine.find((f) => f.stem === worktree) ?? mine[0];
  const first = String(prev.fm["branch"] ?? "");
  const branch = `${first}-${slug}`;
  const taken = branchTakenBy(branch, first);
  if (taken)
    throw new WorkspaceError(
      `${branch} belongs to the workspace ${taken}, so pr push would refuse it: choose another --slug.`,
    );
  const dirty = await deps.run("git", ["-C", wt, "status", "--porcelain"]);
  if (dirty.code !== 0 || dirty.stdout.trim())
    throw new WorkspaceError(
      `${worktree} has uncommitted changes — commit or stash them first.${dirty.stderr.trim() ? ` ${dirty.stderr.trim()}` : ""}`,
    );
  const base = String(prev.fm["base"] ?? "main");
  const fetched = await fetchBase(wt, base, deps);
  if (fetched.code !== 0) throw new WorkspaceError(`git fetch failed — ${fetched.stderr.trim()}`);
  const args = ["switch", "--no-track", "-c", branch, `origin/${base}`];
  const switched = await deps.run("git", ["-C", wt, ...args]);
  if (switched.code !== 0)
    throw new WorkspaceError(`git switch failed — ${switched.stderr.trim()}`);
  const fm = { worktree, repo: prev.fm["repo"], branch, base, status: "draft" };
  fs.writeFileSync(
    file,
    `---\n${YAML.stringify(fm)}---\n# <PR title>\n\n<body: summary, test and exercise results, acceptance table: a result cell of exactly PASS, FAIL or MANUAL (only the reviewer can check it), evidence in its own column — see ${path.basename(prRulesPath(ws))}>\n`,
  );
  const rel = path.relative(ws, file);
  return {
    ok: true,
    lines: [
      `${worktree}-${slug}: draft ${rel} on ${branch} (from origin/${base})`,
      (await deps.commitRecord(ws, "chore: start follow-up PR", [rel])).message,
    ],
  };
}

// ---- remove precondition and close-out -------------------------------------

/** Why a no-PR close-out can't call *ws* untouched: per code worktree, uncommitted changes or commits not on its base. */
async function untouchedBlockers(ws: string, run: Run): Promise<string[]> {
  const out: string[] = [];
  for (const { repo, dir } of await listRepoWorktrees(ws)) {
    const status = await run("git", ["-C", dir, "status", "--porcelain"]);
    if (status.code !== 0) out.push(`${repo}: can't tell whether it has uncommitted changes`);
    else if (status.stdout.trim()) out.push(`${repo}: uncommitted changes`);
    const base = await originBase(dir, run);
    const n = await commitsAhead(dir, base, run);
    if (n === null) out.push(`${repo}: can't tell whether it has commits not on ${base}`);
    else if (n > 0) out.push(`${repo}: ${n} commit(s) not on ${base}`);
  }
  return out;
}

/**
 * SW-1545: *was* as if recorded on today's base, when only version bumps (a release) moved that base and the
 * files differ from the tested ones by exactly those bumps, which rebasing onto them brings in. Anything
 * else, a git failure too, returns *was* as it is, and the gate reruns.
 */
async function pastVersionBumps<T extends GateKey>(
  was: T | null,
  now: GateKey,
  dir: string,
  deps: Deps,
  note: (detail: string) => void,
): Promise<T | null> {
  if (!was || was.base !== now.base || was.base_sha === now.base_sha) return was;
  // The record is a file an agent can write: git would read a value that isn't a sha as an option.
  if (!SHA.test(was.base_sha) || !SHA.test(was.tree)) return was;
  const git = async (...args: string[]) => {
    const r = await deps.run("git", ["-C", dir, ...args]);
    return r.code ? "" : r.stdout;
  };
  const bases = [was.base_sha, now.base_sha];
  if (!versionOnly(await git("diff", "--no-ext-diff", "--no-renames", ...bases))) return was;
  if (was.tree !== now.tree) {
    // Raw lines: each changed path with its blob before and after.
    const bumps = await git("diff-tree", "-r", ...bases);
    if (!bumps || bumps !== (await git("diff-tree", "-r", was.tree, now.tree))) return was;
  }
  note(`origin/${now.base} moved only by version bumps since the recorded pass`);
  return { ...was, base_sha: now.base_sha, tree: now.tree };
}

/** Merge commits on HEAD since `origin/<base>`, or null when git can't count them; the gate (SW-733) and `pr push` (SW-717) refuse any. */
export async function mergesFromBase(dir: string, base: string, run: Run): Promise<number | null> {
  const r = await run("git", [
    "-C",
    dir,
    "rev-list",
    "--merges",
    "--count",
    `origin/${base}..HEAD`,
  ]);
  return r.code ? null : Number(r.stdout.trim() || 0);
}

/**
 * SW-1062: null when HEAD holds the same PR commits as *head*, in order, each kept or modified as a fold
 * or rebase leaves them: their subjects since `origin/<base>` match. Else what differs ("" when it can't
 * compare). Subjects, not `git range-diff`: its patch-similarity pairing splits a fixup that rewrites
 * most of a small commit into a dropped one and an added one.
 */
async function rewriteOutsidePr(
  dir: string,
  base: string,
  head: string,
  deps: Deps,
): Promise<string | null> {
  const subjects = async (tip: string) => {
    const r = await deps.run("git", [
      "-C",
      dir,
      "log",
      "--reverse",
      "--no-merges",
      "--format=%s",
      `origin/${base}..${tip}`,
    ]);
    return r.code ? null : r.stdout.split("\n").filter(Boolean);
  };
  const [theirs, ours] = [await subjects(head), await subjects("HEAD")];
  if (!theirs?.length || !ours) return "";
  if (theirs.length === ours.length && theirs.every((s, i) => s === ours[i])) return null;
  return [
    ...theirs.filter((s) => !ours.includes(s)).map((s) => `dropped: ${s}`),
    ...ours.filter((s) => !theirs.includes(s)).map((s) => `added: ${s}`),
  ].join("\n");
}

/**
 * Force-pushes each open PR's rewritten branch with a lease, so a session can finish rule 5's
 * fix without the person. After a conflict the lease is the PR file's `conflict_head:`, the PR head the
 * conflict wake saw (a fetch can't move it), and becomes the pushed head after a push. With none (a CI
 * fix folded in, a `pr rebase`), the lease is origin's head as read here, and HEAD must hold the same PR
 * commits by subject, in order (none dropped or added). Refuses, and pushes nothing for that file, unless: the worktree is one of
 * this workspace's own (checked without git); the branch is this workspace's own (the PR file's `branch:`, checked out, `<user>/<workspace>[-<slug>]`, not the
 * base); the worktree is clean; it holds no merge commit from its base; origin's branch is still
 * the `conflict_head:` when there is one; and this branch once held the lease (its reflog).
 *
 * @param ws - The workspace folder.
 * @param only - A code worktree's directory name or a PR file's name, as for `pr gate`.
 * @param deps - The services it uses; leave it at its default.
 * @returns `ok`, false when any file was refused or its push failed; `lines`, one per PR file.
 *
 * @example
 * ```ts
 * import { pushPrs } from "werkmeister-core/sdk";
 *
 * const { ok, lines } = await pushPrs("/work/my-workspace");
 * console.log(ok, lines.join("\n"));
 * ```
 */
export async function pushPrs(
  ws: string,
  only?: string,
  deps: Deps = defaultDeps(),
): Promise<{
  /** False when any PR file was refused or its push failed. */
  ok: boolean;
  /** One line per PR file: pushed, refused and why, or failed. */
  lines: string[];
}> {
  const all = readPrFiles(ws);
  // Not selectFiles: it keeps a file named by *only* whatever its status, and its refusal says "set approved".
  const files = all.filter(
    (f) => (!only || f.stem === only || f.dir === only) && statusOf(f) === "open",
  );
  if (!files.length)
    return {
      ok: false,
      lines: [`No open PR to push${only ? ` for ${only}` : ""} (a PR file with status: open).`],
    };
  const lines: string[] = [];
  let ok = true;
  for (const f of files) {
    let sha = "";
    const line = await pushOne(ws, all, f, deps, (head) => {
      sha = head;
    });
    if (line.startsWith("refused") || line.startsWith("failed")) ok = false;
    lines.push(`${f.stem}: ${line}`);
    const fixing = reason(f.fm["fixing"]);
    if (!fixing) continue;
    // SW-1696: only a push that moved the branch can have put the fix `pr hold` waits for on the PR.
    if (line.startsWith("pushed")) {
      const held = await releaseHold(ws, f, deps.run, { sha, sleep: deps.sleep });
      lines.push(`${f.stem}: ${held.line}`);
      if (!held.ok) ok = false;
    } else
      lines.push(
        `${f.stem}: still on hold: ${fixing} (if the fix is on the PR: werkmeister pr hold ${f.stem} --done)`,
      );
  }
  return { ok, lines };
}

async function pushOne(
  ws: string,
  all: PrFile[],
  f: PrFile,
  given: Deps,
  onPushed: (sha: string) => void,
): Promise<string> {
  const stray = strayFile(ws, f);
  if (stray) return `refused: ${stray}`;
  const at = ownWorktree(ws, f.dir, given.run);
  if ("why" in at && at.unset) return `refused: ${at.why}`;
  if ("why" in at)
    return `refused: ${f.dir || "the PR file's worktree"} is not one of this workspace's worktrees of a repo under ${getReposRoot()} (${at.why}; a standalone clone keeps its git config in the workspace, so push it by hand)`;
  const { dir } = at;
  const deps = { ...given, run: at.run };
  const branch = String(f.fm["branch"] ?? "");
  const base = String(f.fm["base"] ?? "main");
  const git = (...args: string[]) => deps.run("git", ["-C", dir, ...args]);
  const own = ownBranch(ws);
  if (!isOwnBranch(branch, own, all))
    return `refused: ${branch || "no branch:"} is not this workspace's own ${own} branch (or a \`pr new\` follow-up of it)`;
  const head = (await git("rev-parse", "--abbrev-ref", "HEAD")).stdout.trim();
  if (head !== branch)
    return `refused: ${f.dir} has ${head || "no branch"} checked out, not ${branch}`;
  const status = await git("status", "--porcelain");
  if (status.code || status.stdout.trim())
    return `refused: ${f.dir} is not clean — commit first:\n${status.stdout.trimEnd() || status.stderr.trim()}`;
  const merges = await mergesFromBase(dir, base, deps.run);
  if (merges !== 0)
    return `refused: ${merges === null ? "cannot count" : merges} merge commit(s) from origin/${base} — rebase instead: git -C ${repoRel(ws, f.dir)} rebase --no-update-refs origin/${base}`;
  // SW-890: never origin/<branch>: a full fetch moves it onto a reviewer's commit, and the lease then drops it.
  const flagged = reason(f.fm["conflict_head"]);
  const remote = await git("ls-remote", "origin", `refs/heads/${branch}`);
  const live = remote.stdout.split(/\s/)[0] ?? "";
  // A commit pushed before the wake is in the lease but was never in this branch, so the rebase lacks it.
  // shortcut: reads the newest 500 reflog entries; a branch rewritten more often than that refuses, push by hand.
  const log = await git("log", "-g", "-n", "500", "--format=%H", `refs/heads/${branch}`);
  const entries = log.code ? [] : log.stdout.split("\n").filter(Boolean);
  const held = async (sha: string) => {
    const unseen = entries.length
      ? await git("rev-list", "-n", "1", sha, "--not", ...entries)
      : null;
    return !!unseen && !unseen.code && !unseen.stdout.trim();
  };
  // SW-1062: with no conflict flagged (a CI fix, a `pr rebase`) the lease is the PR head read here, and
  // the reflog and same-commits checks stand in for the wake's record. A conflict_head an earlier push
  // left behind, which a later `git push` of this branch's own commits moved past, takes that path too.
  const stale = !!flagged && !remote.code && !!live && live !== flagged && (await held(live));
  if (flagged && !stale && (remote.code || live !== flagged))
    return `refused: origin's ${branch} is ${live || "unreadable"}, not ${flagged}, the head the conflict wake saw — someone pushed to the PR since. \`git -C ${repoRel(ws, f.dir)} fetch origin ${branch}\`, rebase keeping their commits (\`git -C ${repoRel(ws, f.dir)} log ${flagged}..origin/${branch}\` lists them), then ask the person to push: \`git -C ${repoRel(ws, f.dir)} push --force-with-lease=${branch}:${live || "<origin's head>"} origin ${branch}\``;
  if (!flagged && (remote.code || !live))
    return `refused: cannot read origin's ${branch}${remote.code ? `: ${(remote.stderr || remote.stdout).trim()}` : " (not pushed: use werkmeister pr open)"}`;
  const check = !flagged || stale;
  const lease = check ? live : flagged;
  if (!(await held(lease)))
    return `refused: origin's ${branch} is ${lease}, which ${f.dir}'s ${branch} never held — someone pushed to the PR before the conflict, and your rebase would drop it. \`git -C ${repoRel(ws, f.dir)} fetch origin ${branch} && git -C ${repoRel(ws, f.dir)} rebase origin/${branch}\` (keeps their commits), rebase onto origin/${base} again, then rerun`;
  if (check) {
    const odd = await rewriteOutsidePr(dir, base, lease, deps);
    if (odd !== null)
      return `refused: the rewrite drops or adds commits, or rewords or reorders them, relative to origin's ${branch} (${lease.slice(0, 12)}), so it is not a CI fix or rebase of the PR's own commits${odd ? `:\n${odd}` : ""}\npush new commits with \`git push\`; for anything else (an \`amend!\` reword too) ask the person`;
  }
  const pushed = (await git("rev-parse", "HEAD")).stdout.trim();
  if (pushed === live) return `nothing to push: origin's ${branch} is already ${live.slice(0, 12)}`;
  const push = await git(
    "push",
    "--no-verify",
    `--force-with-lease=${branch}:${lease}`,
    "origin",
    branch,
  );
  if (push.code) return `failed: ${(push.stderr || push.stdout).trim()}`;
  onPushed(pushed);
  if (check)
    return `pushed ${branch} (lease ${lease.slice(0, 12)}); ${AFTER_REVIEW}, rerun the gate's tests`;
  const swapped = strayFile(ws, f);
  if (swapped)
    return `failed: pushed ${branch}, but its conflict_head: is not recorded: ${swapped}`;
  // A second push in the same fix (the gate's tests failed, amend) leases on what this push put there.
  writePrFields(f, { conflict_head: pushed });
  // Not committed here: an agent can point the workspace folder's own `.git` at another workspace's, or at a git
  // config that runs commands (SW-1709).
  return `pushed ${branch} (lease ${lease.slice(0, 12)}); ${AFTER_REVIEW}, rerun the gate's tests\ncommit ${path.relative(ws, f.path)} on the record branch: it holds the pushed head`;
}

/**
 * Folds each `fixup!` commit into the commit it names, in this workspace's own worktrees:
 * `git rebase --autosquash` onto the merge-base with `origin/<base>`, with a no-op editor and hooks
 * off, set here rather than by the agent (auto mode denies `git -c` and refuses `GIT_SEQUENCE_EDITOR=`).
 * Refuses, and rewrites nothing in that worktree, unless: it is one of this workspace's own; it has
 * this workspace's `<user>/<workspace>` branch checked out; it is clean; and it holds no merge commit from
 * its base. A pushed branch folds too, and its line names `pr push` next.
 *
 * @param ws - The workspace folder.
 * @param only - A code worktree's directory name; omitted, every worktree.
 * @param deps - The services it uses; leave it at its default.
 * @returns `ok`, false when any worktree was refused or its rebase failed; `lines`, one per worktree.
 *
 * @example
 * ```ts
 * import { autosquash } from "werkmeister-core/sdk";
 *
 * const { ok, lines } = await autosquash("/work/my-workspace");
 * console.log(ok, lines.join("\n"));
 * ```
 */
export async function autosquash(
  ws: string,
  only?: string,
  deps: Deps = defaultDeps(),
): Promise<{
  /** False when any worktree was refused or its rebase failed. */
  ok: boolean;
  /** One line per worktree: folded, nothing to fold, refused and why, or failed. */
  lines: string[];
}> {
  const names = repoDirs(ws)
    .map((d) => path.basename(d))
    .filter((n) => !only || n === only);
  if (!names.length)
    return { ok: false, lines: [`No code worktree${only ? ` named ${only}` : ""} in ${ws}.`] };
  const lines: string[] = [];
  let ok = true;
  for (const name of names) {
    const line = await autosquashOne(ws, name, deps);
    if (line.startsWith("refused") || line.startsWith("failed")) ok = false;
    lines.push(`${name}: ${line}`);
  }
  return { ok, lines };
}

async function autosquashOne(ws: string, name: string, given: Deps): Promise<string> {
  const stray = strayWorkspace(ws);
  if (stray) return `refused: ${stray}`;
  const at = ownWorktree(ws, name, given.run);
  if ("why" in at)
    return `refused: ${at.unset ? at.why : `not one of this workspace's worktrees of a repo under ${getReposRoot()} (${at.why})`}`;
  const { dir } = at;
  const deps = { ...given, run: at.run };
  const git = (...args: string[]) => deps.run("git", ["-C", dir, ...args]);
  // shortcut: only the workspace's first branch; a `pr new` follow-up branch folds by hand until one needs it.
  const branch = ownBranch(ws);
  const head = (await git("rev-parse", "--abbrev-ref", "HEAD")).stdout.trim();
  if (head !== branch)
    return `refused: ${head || "no branch"} is checked out, not this workspace's ${branch}`;
  const status = await git("status", "--porcelain");
  if (status.code || status.stdout.trim())
    return `refused: not clean — commit first:\n${status.stdout.trimEnd() || status.stderr.trim()}`;
  const base = String(readPrFiles(ws).find((f) => f.dir === name)?.fm["base"] ?? "main");
  const range = await foldRange(ws, dir, name, branch, base, deps);
  if (typeof range === "string") return range;
  const { onto, n } = range;
  // SW-1346: regenerate: runs the branch's own build, which this pre-approved command never does;
  // only a fold that itself changes a generated file needs it.
  const { generated, entry } = await regenerateNeed(dir, name, onto, deps, true);
  const emptyFold = entry && (await hasEmptyFold(dir, onto, deps));
  if (entry && (generated.length || emptyFold))
    return `refused: ${generated.length ? `the fold changes generated ${generated.join(", ")}, which needs` : "an empty fixup asks for"} ${entry[0]}'s regenerate: at each commit, and that runs the branch's own build: run werkmeister pr rebase --autosquash ${name} (it asks first), which folds the same way and regenerates`;
  const folds = () => countFolds(dir, onto, deps);
  const tree = (await git("rev-parse", "HEAD^{tree}")).stdout.trim();
  let rebase: Awaited<ReturnType<typeof git>>;
  try {
    // SW-1586: in a copy, since `rebase --abort` here would erase an edit made since the check above.
    rebase = await inWorktreeCopy(ws, dir, undefined, deps, async ({ tryGit, land }) => {
      const r = await tryGit(
        "-c",
        "sequence.editor=true",
        "-c",
        "core.editor=true",
        "rebase",
        "-q",
        // Before git 2.44 `--autosquash` needs `-i`; the no-op sequence editor keeps it non-interactive.
        "-i",
        "--autosquash",
        "--no-update-refs",
        onto,
      );
      if (!r.code) await land("the rebase ran");
      return r;
    });
  } catch (e) {
    return `failed: ${e instanceof Error ? e.message : String(e)}\nThe branch was not moved. Commit any edit of yours, then rerun werkmeister pr autosquash ${name}.`;
  }
  if (rebase.code)
    return `failed: the rebase stopped and was aborted, so the branch is as it was:\n${(rebase.stderr || rebase.stdout).trim()}`;
  if (await folds())
    return `failed: a fixup! commit is still there: git -C ${repoRel(ws, name)} log --oneline`;
  if ((await git("rev-parse", "HEAD^{tree}")).stdout.trim() !== tree)
    return `failed: the tree changed — check git -C ${repoRel(ws, name)} reflog`;
  const log = (await git("log", "--oneline", `origin/${base}..HEAD`)).stdout.trimEnd();
  // The tracking ref `pr open`'s push left: no network call from this pre-approved command.
  const pushed = (
    await git("rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`)
  ).stdout.trim();
  return `folded ${n} commit(s), tree unchanged:\n${log}${pushed ? `\n  Next: werkmeister pr push ${name} (the branch is on origin), then, ${AFTER_REVIEW}, werkmeister pr gate --tests.` : ""}`;
}

// SW-1292: a rebase left union-merged snapshots stale under each commit; Q4 keeps regenerate: registry-only.
/**
 * `werkmeister pr rebase [repo]`. Rebases each of this workspace's code branches onto its local
 * `origin/<base>` (fetch first). When the branch touches a file `.gitattributes` marks
 * `linguist-generated`, each rebased commit runs the repo's registry `regenerate:` in its service's
 * container and amends the result in, so no commit keeps a stale union-merged snapshot. `regenerate:`
 * comes from the machine registry only, never the branch's fragment, as the gate's `test:` does.
 *
 * @example
 * ```ts
 * import { rebasePrs } from "werkmeister-core/sdk";
 *
 * const { ok, lines } = await rebasePrs("/work/my-workspace", "app");
 * console.log(ok, lines.join("\n"));
 * ```
 */
export async function rebasePrs(
  ws: string,
  only?: string,
  deps: Deps = defaultDeps(),
  /** Fold each `fixup!` onto the merge-base instead, as `pr autosquash` does, regenerating at each commit. */
  autosquash = false,
): Promise<{
  /** False when any worktree was refused or its rebase failed. */
  ok: boolean;
  /** One line per worktree: rebased (and what was regenerated), nothing to rebase, refused and why, or failed. */
  lines: string[];
}> {
  const names = repoDirs(ws)
    .map((d) => path.basename(d))
    .filter((n) => !only || n === only);
  if (!names.length)
    return { ok: false, lines: [`No code worktree${only ? ` named ${only}` : ""} in ${ws}.`] };
  const lines: string[] = [];
  let ok = true;
  for (const name of names) {
    const line = await rebaseOne(ws, name, deps, autosquash);
    if (line.startsWith("refused") || line.startsWith("failed")) ok = false;
    lines.push(`${name}: ${line}`);
  }
  return { ok, lines };
}

/** The part of `docker inspect <container>` the regenerate step reads. */
type ContainerInspect = {
  Config?: { Image?: string; WorkingDir?: string; User?: string; Env?: string[] };
  Mounts?: { Type: string; Name?: string; Source: string; Destination: string }[];
};

/** The volumes *ws*'s compose.yml declares and does not mark `external`; empty when it can't be read. */
function ownVolumes(ws: string): Set<string> {
  try {
    const vols = YAML.parse(fs.readFileSync(path.join(ws, "compose.yml"), "utf8"))?.volumes ?? {};
    return new Set(
      Object.entries(vols as Record<string, { name?: string; external?: boolean } | null>)
        .filter(([, v]) => !v?.external)
        .map(([key, v]) => v?.name ?? key),
    );
  } catch {
    return new Set();
  }
}

// In the workspace, not the temp folder: a `pr open` inside a container shares only this path with the host.
const regenerateRoot = (ws: string, dir: string) =>
  path.join(dotDir(ws), ".gate", `regenerate-${path.basename(dir)}`);

/**
 * For `pr rebase`, which runs every commit's build in one git step: a folder no workspace owns (SW-1732).
 * shortcut: a killed run's folder stays until the next `pr rebase` of that worktree; sweep them if they pile up.
 */
const rebaseRoot = (ws: string, dir: string) =>
  path.join(sandboxHome(), `regenerate-${path.basename(ws)}+${path.basename(dir)}`);

/** The folders of `inWorktreeCopy`'s copy under *root*: the files, and beside them its git folder. */
const copyFolders = (root: string) => [root, path.join(root, "app"), path.join(root, "git")];

/**
 * The `docker` arguments that run *entry*'s `regenerate:` on `inWorktreeCopy`'s copy, under *root*, of worktree
 * *dir*, or the line that says why it can't.
 */
async function regenerateArgs(
  ws: string,
  dir: string,
  root: string,
  container: string,
  entry: RegenerateEntry,
  deps: Deps,
): Promise<string[] | string> {
  const inspect = await deps.run("docker", ["inspect", container]);
  let found: ContainerInspect = {};
  try {
    found = JSON.parse(inspect.stdout)[0] ?? {};
  } catch {}
  const mounts = found.Mounts ?? [];
  const source = mounts.find((m) => m.Destination === "/app")?.Source ?? "";
  // `feature` is hand-editable: run only in a container whose /app is this worktree, never another workspace's.
  if (inspect.code || (source !== dir && source !== fs.realpathSync(dir)))
    return `refused: ${container}'s /app is ${source || "not mounted (is it running?)"}, not ${dir}`;
  const { Image, WorkingDir, User } = found.Config ?? {};
  if (!Image) return `failed: cannot read ${container}'s image from docker inspect`;
  // SW-1368: the branch's own build runs in a throwaway container of the service's image with the worktree
  // and the workspace's own volumes (node_modules, the pnpm/corepack tools) only: no Docker socket, no
  // werkmeister home, and none of the machine-wide volumes (pnpm store, turbo cache) every workspace's
  // container shares, which compose.yml declares `external` whatever their name. Of the env, only what finds the tools.
  const own = mounts.filter((m) => m.Type === "volume" && m.Name && ownVolumes(ws).has(m.Name));
  const env = (found.Config?.Env ?? []).filter((e) => /^(PATH|COREPACK_[A-Z_]+)=/.test(e));
  return [
    "run",
    "--rm",
    "-v",
    `${path.join(root, "app")}:/app`,
    ...own.flatMap((m) => ["-v", `${m.Name}:${m.Destination}`]),
    ...env.flatMap((e) => ["-e", e]),
    ...(WorkingDir ? ["-w", WorkingDir] : []),
    ...(User ? ["-u", User] : []),
    // As `docker exec` did: the image's entrypoint does not run.
    "--entrypoint",
    "sh",
    Image,
    "-c",
    // `rebase --exec` takes one line: the multi-line wrapper goes base64, eval'd with $0/$@ kept.
    `eval "$(printf %s ${Buffer.from(TEMP_HOME_SCRIPT).toString("base64")} | base64 -d)"`,
    "with-temp-home",
    "--no-wait",
    // SW-1358: the branch's own build runs here, so a run that writes its HOME's .werkmeister fails, as in the gate.
    "--clean-home",
    "sh",
    "-c",
    String(entry[1].regenerate),
  ];
}

/** The regenerate stopped on something a rerun may not meet: a changed worktree, a failed copy, a killed container. */
class RegenerateDropped extends Error {}

/** The docker arguments that regenerate a copy, and the folder it is made in. */
interface Regenerate {
  args: string[];
  root: string;
}

/** A copy of a worktree, as `inWorktreeCopy` hands it out. */
interface WorktreeCopy {
  /** Git in the copy, on a detached HEAD at the branch's tip. Throws when it fails. */
  git: (...args: string[]) => Promise<string>;
  /** The same, returning a failure. */
  tryGit: (...args: string[]) => ReturnType<Deps["run"]>;
  gitDir: string;
  /** Throws when a folder on the way to the copy now links elsewhere; `git` and `tryGit` ask it first. */
  stay: () => void;
  /** Move the worktree's branch to the copy's HEAD, or throw when the worktree changed while *what*. */
  land: (what: string) => Promise<void>;
}

/**
 * Run *use* in a copy of worktree *dir*, so an edit made in the worktree meanwhile is neither committed nor lost
 * (SW-1558, SW-1570): only `land` touches the worktree. *regenerate*: what *use* will run on the copy, which then
 * holds the ignored files too; without it the copy is a checkout of HEAD.
 */
async function inWorktreeCopy<T>(
  ws: string,
  dir: string,
  regenerate: Regenerate | undefined,
  deps: Deps,
  use: (copy: WorktreeCopy) => Promise<T>,
): Promise<T> {
  const tryRun = (...args: string[]) => {
    // SW-1125: no auto gc or maintenance in the shared clone every workspace's worktree uses.
    const quiet = ["core.hooksPath=/dev/null", "maintenance.auto=false", "gc.auto=0"];
    return deps.run("git", [...quiet.flatMap((c) => ["-c", c]), ...args]);
  };
  const run = async (...args: string[]) => {
    const r = await tryRun(...args);
    if (r.code) throw new Error(`git ${args.join(" ")}: ${(r.stderr || r.stdout).trim()}`);
    return r.stdout.trim();
  };
  const here = (...args: string[]) => run("-C", dir, ...args);
  // Out of the workspace, where an agent could make it a link to a folder the steps below then delete and write in
  // (SW-1709). Only `pr open`'s regenerate stays inside: its container can't see any other folder.
  const tmp = regenerate?.root ?? fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-rebase-"));
  const folders = copyFolders(tmp);
  // The git folder is beside the copy, not in it: the branch's own build must not reach the git config used here.
  const [, copy, gitDir] = folders as [string, string, string];
  const real = fs.realpathSync(ws);
  const inside = tmp.startsWith(dotDir(ws) + path.sep);
  // shortcut: a swap between this check and its step still gets through; run git in a container too if that matters.
  const stay = () => {
    if (!regenerate) return;
    const way = inside ? [dotDir(ws), path.dirname(tmp)] : [];
    const out = [...way, ...folders].find((at) =>
      fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink(),
    );
    if (out && !inside) throw new Error(`${out} is now a link to another folder: remove the link`);
    if (out || fs.realpathSync(ws) !== real)
      throw new Error(`${out ?? ws} links out of the workspace`);
  };
  const inCopy = ["-C", copy, `--git-dir=${gitDir}`, `--work-tree=${copy}`];
  const git = async (...args: string[]) => {
    stay();
    return run(...inCopy, ...args);
  };
  const image = regenerate?.args[regenerate.args.indexOf("--entrypoint") + 2];
  const discard = async () => {
    stay();
    const [uid, gid] = [process.getuid?.() ?? 0, process.getgid?.() ?? 0];
    // On a Linux host what the container wrote is root's.
    if (image && uid && fs.existsSync(tmp))
      await deps.run("docker", [
        ...["run", "--rm", "--network", "none", "--pull", "never", "-u", "0:0"],
        ...["-v", `${tmp}:/copy`, "--entrypoint", "chown", image, "-Rh", `${uid}:${gid}`, "/copy"],
      ]);
    stay();
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  if (regenerate) await discard(); // left by a run that was killed
  try {
    // The start before this can wait for minutes, and copying takes seconds: start from a worktree that is its HEAD.
    const edited = await here("status", "--porcelain");
    if (edited)
      throw new RegenerateDropped(`the worktree changed while the container started:\n${edited}`);
    // The branch's name too: someone may switch to another at the same commit.
    const tip = () => here("rev-parse", "HEAD", "--symbolic-full-name", "HEAD");
    const found = await tip();
    const [head = ""] = found.split("\n");
    const common = await here("rev-parse", "--path-format=absolute", "--git-common-dir");
    stay();
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    // Not recursive: it fails on a folder or a link someone put there after the discard.
    if (regenerate) fs.mkdirSync(tmp, { mode: 0o700 });
    fs.mkdirSync(copy);
    // From the source repo, not `dir`: clone reads the config of the repo it is given (SW-1679).
    await run("clone", "-q", "--bare", "--shared", common, gitDir);
    // The identity, signing and ignore rules the person set for this repo only.
    await git("config", "include.path", path.join(common, "config"));
    // As the worktree resolves them: a global `includeIf "gitdir:…"` does not match the copy's git folder.
    const who = await deps.run("git", [
      ...["-C", dir, "config", "--null", "--get-regexp", "^(user|author|committer|gpg|commit)\\."],
    ]);
    for (const entry of who.stdout.split("\0").filter(Boolean)) {
      const [key = "", ...value] = entry.split("\n");
      await git("config", "--add", key, value.join("\n"));
    }
    stay();
    if (fs.existsSync(path.join(common, "info")))
      fs.cpSync(path.join(common, "info"), path.join(gitDir, "info"), { recursive: true });
    await git("update-ref", "--no-deref", "HEAD", head);
    // The ignored files too: the build needs each package's node_modules, which only the root one is a volume for.
    const copyWorktree = async () => {
      stay();
      fs.rmSync(copy, { recursive: true, force: true });
      await fs.promises.cp(dir, copy, {
        recursive: true,
        verbatimSymlinks: true,
        preserveTimestamps: true,
        mode: fs.constants.COPYFILE_FICLONE,
        // cp throws on a socket or a pipe, which a dev server may keep here.
        filter: (src) => {
          const s = fs.lstatSync(src, { throwIfNoEntry: false });
          const copied = s?.isFile() || s?.isDirectory() || s?.isSymbolicLink();
          // Nor a folder's own `.git`: committed as a submodule, its config would run commands in git here (SW-1679).
          // In any case: macOS finds `.GIT` as `.git`.
          return Boolean(copied) && path.basename(src).toLowerCase() !== ".git";
        },
      });
    };
    if (regenerate) {
      // A watcher can delete a file mid-copy: once more, then stop.
      await copyWorktree()
        .catch(copyWorktree)
        .catch((e: Error) => {
          throw new RegenerateDropped(`cannot copy the worktree: ${e.message}`);
        });
      await git("reset", "-q");
      const late = await git("status", "--porcelain");
      if (late) throw new RegenerateDropped(`the worktree changed while it was copied:\n${late}`);
    } else await git("reset", "-q", "--hard");
    const land = async (what: string) => {
      const to = await git("rev-parse", "HEAD");
      // Before the check: --keep below saves an edit made after it, not a commit.
      if (to !== head)
        await here("fetch", "-q", "--no-tags", "--no-recurse-submodules", gitDir, "HEAD");
      const now = await here("status", "--porcelain");
      if (now || (await tip()) !== found)
        throw new RegenerateDropped(
          `the worktree changed while ${what}, so its result was dropped${now && `:\n${now}`}`,
        );
      if (to !== head) await here("reset", "-q", "--keep", to);
    };
    const tryGit = async (...args: string[]) => {
      stay();
      return tryRun(...inCopy, ...args);
    };
    return await use({ git, tryGit, gitDir, stay, land });
  } finally {
    // A copy that can't go is not the caller's failure: the next regenerate, close-out or the temp folder's own
    // clean-up removes it.
    await discard().catch(() => {});
  }
}

/**
 * SW-1679: run in the copy after each regenerate, before any git there. The branch's build can write a `.git` into a
 * folder committed as a submodule, and git here would run the commands its config names. The copy's own is beside it.
 */
const DROP_GIT_DIRS = ["find", ".", "-iname", ".git", "-prune", "-exec", "rm", "-rf", "{}", "+"];

/**
 * SW-1279: after `pr open`'s own rebase, run *entry*'s `regenerate:` on the rebased HEAD and fold each file it
 * changes into the branch commit that last touched it. Returns those files, none when all were current. On a
 * throw the worktree and HEAD are as they were found.
 */
async function regenerateRebased(
  ws: string,
  dir: string,
  onto: string,
  container: string,
  entry: RegenerateEntry,
  deps: Deps,
): Promise<string[]> {
  const root = regenerateRoot(ws, dir);
  const args = await regenerateArgs(ws, dir, root, container, entry, deps);
  if (typeof args === "string") throw new Error(args);
  const refs = await deps.run("git", ["-C", dir, "rev-parse", onto, "ORIG_HEAD"]);
  if (refs.code) throw new Error(`git rev-parse ${onto} ORIG_HEAD: ${refs.stderr.trim()}`);
  const [base, before] = refs.stdout.trim().split("\n") as [string, string];
  return inWorktreeCopy(ws, dir, { args, root }, deps, async ({ git, gitDir, stay, land }) => {
    const ran = await deps.run("docker", args);
    // docker's own failure, and a kill for lack of memory, may pass on a rerun.
    if (ran.code)
      throw new ([125, 137].includes(ran.code) ? RegenerateDropped : Error)(
        `${entry[0]}'s regenerate: exited ${ran.code}\n${failedRowExcerpt(ran.stdout + ran.stderr, 15)}`,
      );
    const [find = "", ...rest] = DROP_GIT_DIRS;
    stay();
    const dropped = await deps.run(find, rest, path.join(path.dirname(gitDir), "app"));
    if (dropped.code)
      throw new Error(`cannot remove a .git folder regenerate: wrote: ${dropped.stderr.trim()}`);
    const changed = await git("diff", "--name-only");
    const added = await git("ls-files", "--others", "--exclude-standard");
    const files = `${changed}\n${added}`.split("\n").filter(Boolean);
    // From before the rebase (ORIG_HEAD), by subject: a change both sides made alike is gone from the rebased commit.
    const bySubject = new Map<string, string[]>();
    for (const f of files) {
      const subject = await git("log", "-1", "--format=%s", `${base}..${before}`, "--", f);
      if (!subject)
        throw new Error(
          `${entry[0]}'s regenerate: also changed ${f}, which no commit of this branch touches`,
        );
      bySubject.set(subject, [...(bySubject.get(subject) ?? []), f]);
    }
    for (const [subject, own] of bySubject)
      await git("commit", "-q", "-m", `fixup! ${subject}`, "--", ...own);
    if (files.length) {
      const tree = await git("rev-parse", "HEAD^{tree}");
      await git(
        "-c",
        "sequence.editor=true",
        "-c",
        "core.editor=true",
        "rebase",
        "-q",
        // Before git 2.44 `--autosquash` needs `-i`; the no-op sequence editor keeps it non-interactive.
        "-i",
        "--autosquash",
        "--no-update-refs",
        base,
      );
      // The rebase dropped that commit as empty, so nothing took the fixup.
      if (await countFolds(gitDir, base, deps))
        throw new Error(`no commit left to amend ${files.join(", ")} into`);
      // Two commits with one subject: git amends the older, and a union merge then mangles the file without a stop.
      if ((await git("rev-parse", "HEAD^{tree}")) !== tree)
        throw new Error(`amending ${files.join(", ")} changed the result`);
    }
    // An edit or a commit made meanwhile stops here, also with no diff: the tests after this read the worktree.
    await land(`${entry[0]}'s regenerate: ran`);
    return files;
  });
}

async function rebaseOne(
  ws: string,
  name: string,
  given: Deps,
  autosquash: boolean,
): Promise<string> {
  const stray = strayWorkspace(ws);
  if (stray) return `refused: ${stray}`;
  const at = ownWorktree(ws, name, given.run);
  if ("why" in at)
    return `refused: ${at.unset ? at.why : `not one of this workspace's worktrees of a repo under ${getReposRoot()} (${at.why})`}`;
  const { dir } = at;
  const deps = { ...given, run: at.run };
  const git = (...args: string[]) => deps.run("git", ["-C", dir, ...args]);
  // shortcut: only the workspace's first branch, as autosquash; a `pr new` follow-up rebases by hand.
  const branch = ownBranch(ws);
  const head = (await git("rev-parse", "--abbrev-ref", "HEAD")).stdout.trim();
  if (head !== branch)
    return `refused: ${head || "no branch"} is checked out, not this workspace's ${branch}`;
  const status = await git("status", "--porcelain");
  if (status.code || status.stdout.trim())
    return `refused: not clean — commit first:\n${status.stdout.trimEnd() || status.stderr.trim()}`;
  const base = String(listPrFiles(ws).find((f) => f.dir === name)?.fm["base"] ?? "main");
  let onto = `origin/${base}`;
  if (autosquash) {
    // SW-1346: `pr autosquash`'s fold, onto the merge-base, with the regenerate step below.
    const range = await foldRange(ws, dir, name, branch, base, deps);
    if (typeof range === "string") return range;
    onto = range.onto;
  } else {
    const behind = await git("rev-list", "--count", `HEAD..${onto}`);
    if (behind.code) return `failed: cannot read ${onto}: ${behind.stderr.trim()}`;
    if (behind.stdout.trim() === "0")
      return `nothing to rebase: HEAD already holds ${onto} (fetch it first: git -C ${repoRel(ws, name)} fetch origin ${base})`;
  }
  const { generated, entry } = await regenerateNeed(dir, name, onto, deps);
  let regenerate: Regenerate | undefined;
  let exec: string[] = [];
  let note = "";
  if (generated.length || (entry && autosquash && (await hasEmptyFold(dir, onto, deps)))) {
    if (!entry) {
      note = `\n  It changes generated ${generated.join(", ")}, and no service of ${name} has a regenerate: in the machine registry: regenerate and amend each commit by hand.`;
    } else {
      const feature = String(loadConfigFile(ws, null)["feature"] ?? readEnv(ws, "FEATURE")).trim();
      const container = containerOf(feature, entry[0]);
      const root = rebaseRoot(ws, dir);
      const args = await regenerateArgs(ws, dir, root, container, entry, deps);
      if (typeof args === "string") return args;
      regenerate = { args, root };
      // As execRun's docker: the rebase's exec shell gets childEnv's PATH, where /usr/bin beats a fake.
      const inContainer = [toolBin("docker"), ...args].map(shellQuote).join(" ");
      const drop = DROP_GIT_DIRS.map(shellQuote).join(" ");
      // `stay`, between the steps git runs by itself: a build can take minutes, and a link would lead the next one out.
      const folders = copyFolders(root).map(shellQuote).join(" ");
      // It kills the git that runs it: told that the step failed, that git would write its stopped rebase through the link.
      const noLink = `for at in ${folders}; do [ ! -L "$at" ] || kill -KILL $PPID $$; done`;
      // Also after a failed run: the conflict check below runs git in the copy.
      const step = `${noLink}; ${inContainer}; ran=$?; ${drop} && (exit $ran)`;
      exec = ["--exec", `${step} && { ${noLink}; } && git commit -q --amend --no-edit -a`];
      note = `\n  Regenerated ${generated.join(", ") || "the generated files"} at each commit with ${entry[0]}'s regenerate: in a throwaway container of ${container}'s image.`;
    }
  }
  const rerun = `rerun werkmeister pr rebase ${autosquash ? "--autosquash " : ""}${name}.`;
  const ontoSha = (await git("rev-parse", onto)).stdout.trim();
  let conflicts = "";
  let rebase: Awaited<ReturnType<typeof git>>;
  try {
    rebase = await inWorktreeCopy(ws, dir, regenerate, deps, async ({ git, tryGit, land }) => {
      const r = await tryGit(
        "-c",
        "sequence.editor=true",
        "-c",
        "core.editor=true",
        "rebase",
        "-q",
        // Before git 2.44 `--autosquash` needs `-i`; the no-op sequence editor keeps it non-interactive.
        ...(autosquash ? ["-i", "--autosquash"] : []),
        "--no-update-refs",
        ...exec,
        ontoSha,
      );
      if (r.code)
        conflicts = (
          await tryGit("diff", "--ignore-submodules=dirty", "--name-only", "--diff-filter=U")
        ).stdout.trim();
      else {
        await land("the rebase ran");
        // `commit -a` leaves out a file regenerate: newly makes, and the copy goes.
        // One the worktree still has is an ignored file main stopped ignoring.
        const made = (await git("ls-files", "-z", "--others", "--exclude-standard"))
          .split("\0")
          .filter((f) => f && !fs.existsSync(path.join(dir, f)));
        if (made.length)
          note += `\n  regenerate: also made ${made.join(", ")}, which no commit holds: run it in the worktree and commit that.`;
      }
      return r;
    });
  } catch (e) {
    return `failed: ${e instanceof Error ? e.message : String(e)}\nThe branch was not moved. Commit any edit of yours, then ${rerun}`;
  }
  if (rebase.code) {
    let next = "";
    if (conflicts && autosquash)
      next = `\nA commit does not apply cleanly once the fixups are folded: change the fixup, then ${rerun}`;
    else if (conflicts) {
      const wt = repoRel(ws, name);
      next = `\n${handRebaseSteps(wt, base)}`;
      next += exec.length
        ? `\nThe branch changes generated ${generated.join(", ")}: in a conflict there keep the base's side (the HEAD half). After the rebase, regenerate at each commit (the second command asks first):\n  git -C ${wt} commit --fixup HEAD --allow-empty\n  werkmeister pr rebase --autosquash ${name}`
        : note;
    } else if (exec.length)
      next = `\nNo file conflicts: fix the regenerate: failure above, then ${rerun}`;
    return `failed: the rebase stopped and was aborted, so the branch is as it was:\n${(conflicts ? `conflicts: ${conflicts.split("\n").join(", ")}\n` : "") + (rebase.stderr || rebase.stdout).trim()}${next}`;
  }
  if (autosquash && (await countFolds(dir, onto, deps)))
    return `failed: a fixup! commit is still there: git -C ${repoRel(ws, name)} log --oneline`;
  const pushed = (
    await git("rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`)
  ).stdout.trim();
  const log = (await git("log", "--oneline", `${onto}..HEAD`)).stdout.trimEnd();
  return `rebased onto ${onto}:\n${log}${note}\n  Next: ${pushed ? `werkmeister pr push ${name}, then, ${AFTER_REVIEW}, ` : ""}werkmeister pr gate --tests.`;
}

/**
 * `pr autosquash`'s checks before a fold, shared with `pr rebase --autosquash` (SW-1346): no merge commit
 * from the base, a merge-base, and a fixup to fold. The merge-base and the fold count, or the line to print.
 * A pushed branch folds too: `pr push` takes the rewrite when it only modifies the PR's commits (SW-1062).
 */
async function foldRange(
  ws: string,
  dir: string,
  name: string,
  branch: string,
  base: string,
  deps: Deps,
): Promise<{ onto: string; n: number } | string> {
  const git = (...args: string[]) => deps.run("git", ["-C", dir, ...args]);
  const merges = await mergesFromBase(dir, base, deps.run);
  if (merges !== 0)
    return `refused: ${merges === null ? "cannot count" : merges} merge commit(s) from origin/${base} — rebase instead: git -C ${repoRel(ws, name)} rebase --no-update-refs origin/${base}`;
  const mb = await git("merge-base", "HEAD", `origin/${base}`);
  if (mb.code) return `failed: no merge-base with origin/${base}: ${mb.stderr.trim()}`;
  const onto = mb.stdout.trim();
  const n = await countFolds(dir, onto, deps);
  if (!n) return `nothing to fold: no fixup! commit since origin/${base}`;
  return { onto, n };
}

/** The `fixup!`, `squash!` and `amend!` commits in `<onto>..HEAD`. */
const FOLD_ADVICE = (n: number) =>
  "unfolded fixup commits: run `werkmeister pr autosquash` (`werkmeister pr rebase --autosquash <repo>` " +
  `when it refuses on a generated file), then rerun the gate (${n} fixup!/squash!/amend! commit${n === 1 ? "" : "s"})`;

async function countFolds(dir: string, onto: string, deps: Pick<Deps, "run">): Promise<number> {
  return (await deps.run("git", ["-C", dir, "log", "--format=%s", `${onto}..HEAD`])).stdout
    .split("\n")
    .filter((s) => /^(fixup|squash|amend)! /.test(s)).length;
}

/**
 * SW-1379: does `<onto>..HEAD` hold an empty fixup? The hand steps end with one to ask for the regenerate: when
 * every conflict in a generated file took the base's copy, the branch no longer changes it, though its sources do.
 */
async function hasEmptyFold(dir: string, onto: string, deps: Deps): Promise<boolean> {
  const args = ["log", "--format=%x00", "--name-only", "-E", "--grep=^(fixup|squash|amend)! "];
  return (await deps.run("git", ["-C", dir, ...args, `${onto}..HEAD`])).stdout
    .split("\0")
    .slice(1)
    .some((files) => !files.trim());
}

/**
 * The files `.gitattributes` marks `linguist-generated` that `<onto>..HEAD` changes (with *foldsOnly*, that its
 * `fixup!`, `squash!` and `amend!` commits change), which need a regenerate at each commit, and the service of
 * repo *name* with a registry `regenerate:`, if one has it (SW-1292, SW-1346).
 */
async function regenerateNeed(
  dir: string,
  name: string,
  onto: string,
  deps: Deps,
  foldsOnly = false,
): Promise<{ generated: string[]; entry?: RegenerateEntry }> {
  const git = (...args: string[]) => deps.run("git", ["-C", dir, ...args]);
  const listed = foldsOnly
    ? await git(
        "log",
        "--format=",
        "--name-only",
        "-E",
        "--grep=^(fixup|squash|amend)! ",
        `${onto}..HEAD`,
      )
    : await git("diff", "--name-only", `${onto}...HEAD`);
  const touched = [...new Set(listed.stdout.split("\n").filter(Boolean))];
  const attrs = touched.length
    ? (await git("check-attr", "linguist-generated", "--", ...touched)).stdout
    : "";
  const generated = [...attrs.matchAll(/^(.+): linguist-generated: (?:set|true)$/gm)].map(
    (m) => m[1],
  );
  return { generated, entry: regenerateEntry(name, deps) };
}

type RegenerateEntry = [string, Deps["services"][string]];

/** The service of repo *name* with a `regenerate:` in the machine registry, if one has it. */
const regenerateEntry = (name: string, deps: Deps): RegenerateEntry | undefined =>
  Object.entries(deps.services).find(
    ([, s]) => s.repo === name && typeof s.regenerate === "string" && s.regenerate.trim(),
  );

/** The abandon comment: the reason verbatim, and where the post-mortem survives the folder's removal (SW-795). */
async function abandonComment(ws: string, why: string, deps: Deps): Promise<string> {
  const lines = [`Abandoned, not shipped: ${why}`];
  if (fs.existsSync(path.join(ws, "postmortem.md"))) {
    const r = await deps.run("git", ["-C", ws, "rev-parse", "--abbrev-ref", "HEAD"]);
    const branch = r.code === 0 ? r.stdout.trim() : "";
    lines.push(
      `Post-mortem: postmortem.md on ${branch && branch !== "HEAD" ? `branch ${branch}` : "the workspace's record branch"}, pushed at removal.`,
    );
  }
  return lines.join("\n");
}

/** `--keep-open`: back in the queue instead of Done (SW-795). */
// shortcut: To Do is Jira's default name; make it an issue_statuses point if a project names it otherwise.
// GitHub's `open` drops the issue's `status:` labels, so a no-board ready list shows it again (SW-1320).
async function reopenIssue(
  tracker: IssueTrackerStrategy,
  ref: string,
  comment: string,
): Promise<string> {
  const status = tracker.id === "jira" ? "To Do" : "open";
  try {
    await tracker.updateIssue(ref, { status, comment });
    return `${ref} → ${status}`;
  } catch (e) {
    return `${ref} not moved to "${status}": ${(e as Error).message}`;
  }
}

/** The VS Code extension's terminal.ts writes one file per session shell pid here, holding its cwd (SW-421). */
const vscodeTerminalsDir = (): string => path.join(sandboxHome(), "vscode-terminals");

const isIn = (ws: string, dir: string): boolean => dir === ws || dir.startsWith(ws + path.sep);

/** Shell pid → cwd of the extension's session terminals whose cwd is in *ws*. */
function vscodeSessionsIn(ws: string, dir: string): Map<string, string> {
  const owned = new Map<string, string>();
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return owned;
  }
  for (const pid of names) {
    try {
      const cwd = fs.readFileSync(path.join(dir, pid), "utf8");
      if (isIn(ws, cwd)) owned.set(pid, cwd);
    } catch {}
  }
  return owned;
}

/**
 * Close-out is finished with *ws*: drop its sessions' pid files, the extension's cue to close those
 * terminals. Not sooner: close-out usually runs inside one of them, and still has branches to delete.
 */
export function releaseVscodeSessions(ws: string, dir: string = vscodeTerminalsDir()): void {
  for (const pid of vscodeSessionsIn(ws, dir).keys())
    fs.rmSync(path.join(dir, pid), { force: true });
}

/**
 * Running terminal `claude` sessions (a TTY, so not the desktop app's or VS Code's) whose cwd is in *ws*.
 * Nothing outside a terminal can end one, so close-out names them for the person to `/exit`. A session
 * under a VS Code extension shell in *ws* is left out: the extension closes it after close-out (SW-421).
 */
export async function openTerminalSessions(
  ws: string,
  run: Run = execRun,
  ownedDir: string = vscodeTerminalsDir(),
): Promise<string[]> {
  const ps = await run("ps", ["-axo", "pid=,ppid=,tty=,comm="]);
  if (ps.code !== 0) return [];
  const owned = vscodeSessionsIn(ws, ownedDir);
  const ttys = new Map<string, string>();
  for (const line of ps.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (m && path.basename(m[4]) === "claude" && m[3] !== "??" && m[3] !== "?" && !owned.has(m[2]))
      ttys.set(m[1], m[3]);
  }
  if (!ttys.size) return [];
  const lsof = await run("lsof", ["-a", "-d", "cwd", "-Fpn", "-p", [...ttys.keys()].join(",")]);
  // lsof exits 1 when some pid has gone; what it printed is still good.
  const out: string[] = [];
  let pid = "";
  for (const line of lsof.stdout.split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1);
    else if (line.startsWith("n") && ttys.has(pid)) {
      const cwd = line.slice(1);
      if (isIn(ws, cwd))
        out.push(`terminal session: pid ${pid} on ${ttys.get(pid)} in ${cwd} — /exit it`);
    }
  }
  return out;
}

/**
 * Closes out a finished workspace and removes it. This is destructive: for a
 * shipped workspace it moves the issue to done, writes `closeout.md`, removes
 * the workspace (its containers, worktrees and folder) and deletes the merged
 * branches, locally and on `origin`. Runs in-process and calls `git` and the
 * issue tracker. Running it again after a removal that failed finishes the job.
 *
 * @param name - The workspace's folder name.
 * @param opts - `abandon`: give up on unshipped work with this reason; the issue
 * moves to its `abandoned` status (Jira: Done) with the reason and the post-mortem's
 * branch as a comment, and every branch is pushed and kept.
 * `keepOpen`: with `abandon`, put the issue back as To Do (GitHub: left open, its `status:` labels removed) instead.
 * `noPr`: the work changed no repo, so close it as done with this reason instead of a PR.
 * `skipPostmortem`: close without a `postmortem.md`, with this reason.
 * Each needs a non-empty reason; `noPr` can't be combined with the other two.
 * @param deps - The services it uses; leave it at its default.
 * @returns `command`, the matching CLI command; `output`, what it did, one step per line;
 * `path`, the workspace folder (now removed); and `terminals`, `claude` sessions
 * still running in that folder, for a person to exit.
 * @throws {@link WorkspaceError} when `name` is not a workspace, a reason is
 * empty, the options conflict, another close-out of it is running, the
 * workspace has no `postmortem.md` (without `skipPostmortem`), or a PR is not
 * yet shipped, closed or abandoned (without `abandon` or `noPr`).
 *
 * @example
 * ```ts
 * import { closeOut, WorkspaceError } from "werkmeister-core/sdk";
 *
 * try {
 *   const { output, terminals } = await closeOut("my-workspace");
 *   console.log(output, ...terminals);
 * } catch (e) {
 *   if (e instanceof WorkspaceError) console.error(e.message);
 *   else throw e;
 * }
 * ```
 */
export async function closeOut(
  name: string,
  opts: { abandon?: string; skipPostmortem?: string; noPr?: string; keepOpen?: boolean } = {},
  deps: Deps = defaultDeps(),
): ReturnType<typeof closeOutUntimed> {
  const ws = await resolveWorkspaceDir(name).catch(() => null);
  const run = () => closeOutUntimed(name, opts, deps);
  return ws
    ? timed(opts.abandon?.trim() ? "workspace.abandon" : "workspace.close", ws, run)
    : run();
}

async function closeOutUntimed(
  name: string,
  opts: { abandon?: string; skipPostmortem?: string; noPr?: string; keepOpen?: boolean },
  deps: Deps,
): Promise<{
  /** The equivalent CLI command, e.g. `werkmeister workspace close <name>`. */
  command: string;
  /** What close-out did, one step per line. */
  output: string;
  /** The workspace folder (removed on success). */
  path: string;
  /** Terminal `claude` sessions still running in the folder, for the person to `/exit`. */
  terminals: string[];
}> {
  const why = opts.abandon?.trim();
  if (opts.abandon !== undefined && !why) {
    throw new WorkspaceError(
      `Abandon needs a reason: werkmeister workspace abandon "<reason>" ${name}`,
    );
  }
  const skip = opts.skipPostmortem?.trim();
  if (opts.skipPostmortem !== undefined && !skip) {
    throw new WorkspaceError(
      `Skipping the post-mortem needs a reason: werkmeister workspace close ${name} --skip-postmortem "<reason>"`,
    );
  }
  if (opts.keepOpen && !why) {
    throw new WorkspaceError(
      `--keep-open puts an abandoned issue back in the queue, so it needs abandon: werkmeister workspace abandon "<reason>" ${name} --keep-open`,
    );
  }
  const noPr = opts.noPr?.trim();
  if (opts.noPr !== undefined && !noPr) {
    throw new WorkspaceError(
      `--no-pr needs a reason: werkmeister workspace close ${name} --no-pr "<reason>"`,
    );
  }
  if (noPr && (why || skip)) {
    throw new WorkspaceError(
      `--no-pr closes a finished workspace as done, so it can't be combined with ${why ? "abandon" : "--skip-postmortem"}.`,
    );
  }
  const ws = await resolveWorkspaceDir(name).catch((e: Error) => {
    // A finished close-out removed the folder, so a rerun lands here (SW-90).
    throw /^No such workspace/.test(e.message)
      ? new WorkspaceError(`${e.message} — already closed out, or never created.`)
      : e;
  });
  // Fail fast rather than wait: the pane, MCP server and VS Code call this in long-lived processes,
  // and the run holding the lock reports the outcome itself.
  const lock = path.join(sandboxHome(), `close-out-${path.basename(ws)}.lock`);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  if (!takeLock(lock)) {
    throw new WorkspaceError(
      `close-out of '${name}' is already running; that run reports the result. If none is, delete ${lock}.`,
    );
  }
  try {
    return await closeOutLocked(name, ws, why, skip, noPr, !!opts.keepOpen, deps);
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

async function closeOutLocked(
  name: string,
  ws: string,
  why: string | undefined,
  skip: string | undefined,
  noPr: string | undefined,
  keepOpen: boolean,
  deps: Deps,
): Promise<{ command: string; output: string; path: string; terminals: string[] }> {
  const command = `werkmeister workspace ${why ? "abandon <reason>" : "close"} ${name}`;
  const cfg = loadConfigFile(ws, null);
  // SW-1516: close-out skips removalBlockers, and the post-mortem just before it is what makes these edits.
  const edit = standardsEditBlocker(ws);
  if (edit) throw new WorkspaceError(`'${name}' is not closed out: ${edit}.`);
  // SW-108: a run's lessons go with the workspace unless someone asks for them on purpose.
  // A retry (closeout.md written, removal failed) already passed this.
  const postmortem = path.join(ws, "postmortem.md");
  const postmortemRefusal =
    !skip && !fs.existsSync(path.join(ws, "closeout.md")) && !fs.existsSync(postmortem)
      ? `'${name}' has no postmortem.md. Run the post-mortem first: ask Claude to close out (the werkmeister \`postmortem\` skill), ` +
        `or skip it with \`werkmeister workspace ${why ? 'abandon "<reason>"' : "close"} ${name} --skip-postmortem "<reason>"\`.`
      : null;
  // Before abandonWorkspace, which rewrites the PR files: a refusal changes nothing.
  if (why && postmortemRefusal) throw new WorkspaceError(postmortemRefusal);
  // A retry after a failed removal: the issue already moved and has the comment, so it is not posted twice.
  const retry = fs.existsSync(path.join(ws, "closeout.md"));
  if (why) abandonWorkspace(ws, why);
  const life = lifecycleOf(ws);
  const spikeDone =
    life.prs.length === 0 &&
    String(cfg["work_type"] ?? "")
      .trim()
      .toLowerCase() === "spike";
  // A retry (closed-out) passed these checks on its first run.
  if (noPr && life.state !== "closed-out") {
    if (life.prs.length) {
      throw new WorkspaceError(
        `'${name}' has PR files (${life.prs.map((p) => p.stem).join(", ")}); --no-pr is only for a workspace whose work needed no PR.`,
      );
    }
    if (!fs.existsSync(postmortem)) {
      throw new WorkspaceError(
        `'${name}' has no postmortem.md. --no-pr closes a finished workspace: run the post-mortem first (the werkmeister \`postmortem\` skill).`,
      );
    }
    const touched = await untouchedBlockers(ws, deps.run);
    if (touched.length) {
      throw new WorkspaceError(
        `'${name}' changed a repo, so --no-pr can't close it: ${touched.join("; ")}. ` +
          `Commit and open a PR (\`werkmeister pr open\`), or give up with \`werkmeister workspace abandon "<reason>" ${name}\`.`,
      );
    }
  }
  // closed-out: closeout.md was written but removal failed; running again finishes it.
  if (
    !(
      life.state === "shipped" ||
      life.state === "abandoned" ||
      life.state === "closed-out" ||
      spikeDone ||
      noPr
    )
  ) {
    const detail = life.prs.map((p) => `${p.stem}: ${p.status}`).join(", ") || "no PR files";
    throw new WorkspaceError(
      `'${name}' is ${life.state} (${detail}). Close-out needs every PR shipped, closed or abandoned — run \`werkmeister pr status\` after the release, ` +
        `or give up with \`werkmeister workspace abandon "<reason>" ${name}\`.` +
        // Only skip_release reaches merged with nothing to release; a PR with a changeset must wait (#145, SW-393).
        (life.prs.some((p) => p.status === "merged" && p.skip_release)
          ? " A merged PR with skip_release that ships nothing never gets a tag: if so, set `release: none` in its PR file, then run `werkmeister pr status`."
          : "") +
        (life.prs.length
          ? ""
          : ` If the work changed no repo, close it as done: \`werkmeister workspace close ${name} --no-pr "<reason>"\`.`),
    );
  }
  // After the ship check, so an unshipped workspace hears that first.
  if (postmortemRefusal) throw new WorkspaceError(postmortemRefusal);
  // Not from the state alone: shipped + newly abandoned PR files read `shipped`, and a retry reads
  // `closed-out`; neither may post "Shipped:" or delete branches.
  const abandoned =
    !!why ||
    life.state === "abandoned" ||
    (life.state === "closed-out" && life.prs.some((p) => p.status === "abandoned"));

  const lines: string[] = [];
  const refs = issueRefsOf(cfg);
  let issueLine = "none";
  if (refs.length) {
    const comment = why && !retry && (await abandonComment(ws, why, deps));
    // A tracker refusal or no project for the ref is a warning here, not a stopped close-out.
    issueLine = await eachIssue(refs, (ref) =>
      withTracking(cfg, ref, deps, async ({ tracker, statuses }) => {
        if (why && !retry && keepOpen) return reopenIssue(tracker, ref, comment || why);
        if (why && !retry)
          return moveIssue(tracker, ref, "abandoned", statuses, {
            comment: comment || why,
            alwaysComment: true,
          });
        if (abandoned) {
          // A retry: the first run already commented.
          const current = (await tracker.fetchIssue(ref))?.status ?? "";
          return `${ref} left ${current || "as is"} (abandoned)`;
        }
        if (noPr && life.state !== "closed-out")
          // alwaysComment: the issue may already be Done (SW-261 was), and the reason still belongs on it.
          // Not on a retry, which would post it twice.
          return (
            (await moveIssue(tracker, ref, "done", statuses, {
              comment: `No PR needed: ${noPr}`,
              alwaysComment: true,
            })) || `${ref} left as is (no done status configured)`
          );
        return (
          (await moveIssue(tracker, ref, "done", statuses, {
            comment: shippedComment(readPrFiles(ws).filter((f) => statusOf(f) === "shipped")),
          })) || `${ref} left as is (no done status configured)`
        );
      }),
    );
    lines.push(`Issue: ${issueLine}`);
  }

  const files = readPrFiles(ws);
  try {
    // Before removal: the transcripts it reads are keyed by this folder's path (SW-206).
    const outcome = abandoned ? "abandoned" : "shipped";
    const usage = await writeUsageSnapshot(ws, name, cfg, outcome);
    const context = await writeContextSnapshot(ws, name, cfg, outcome);
    // The team view (SW-1104): the record-branch push at removal shares this run's events.
    const slice = workspaceSlice(ws);
    if (slice.length) fs.writeFileSync(path.join(ws, "metrics.jsonl"), `${slice.join("\n")}\n`);
    writeLogRecord(ws);
    const coverage = writeCoverageSnapshot(
      ws,
      files.map((f) => ({ dir: f.dir, base: String(f.fm["base"] ?? "main") })),
    );
    fs.writeFileSync(
      path.join(ws, "closeout.md"),
      renderCloseout(
        files,
        issueLine,
        [
          why && `Abandoned: ${why}`,
          noPr && `No PR needed: ${noPr}`,
          skip
            ? `Post-mortem skipped: ${skip}`
            : fs.existsSync(postmortem) && "Post-mortem: postmortem.md",
          usage,
          context,
          coverage,
        ]
          .filter(Boolean)
          .join("\n") || undefined,
      ),
    );
  } catch (e) {
    // Removed while the issue moved, by something outside this lock (`werkmeister feature drop`, rm).
    if ((e as NodeJS.ErrnoException).code !== "ENOENT" || fs.existsSync(ws)) throw e;
    lines.push(`'${name}' is already closed out or removed: ${ws} is gone.`);
    releaseVscodeSessions(ws);
    return { command, output: lines.join("\n"), path: ws, terminals: [] };
  }
  const branches: Array<{ src: string; branch: string }> = [];
  // An adopted PR's branch was never this workspace's to delete; an abandoned one keeps them on origin
  // (removal deletes the local copies only where origin has their tip).
  for (const f of abandoned
    ? []
    : files.filter(
        (x) => (statusOf(x) === "merged" || statusOf(x) === "shipped") && !x.fm["adopted"],
      )) {
    const src = await deps.sourceOf(repoDir(ws, f.dir));
    if (src && f.fm["branch"]) branches.push({ src, branch: String(f.fm["branch"]) });
  }

  // Before removal: the cwd of a session in a deleted folder no longer matches it.
  const terminals = await deps.terminals(ws);
  lines.push((await deps.remove(name, abandoned)).output);

  // After removal, which already deleted the local branches (SW-1134): only origin's are left.
  for (const { src, branch } of branches) {
    const remote = await deps.run("git", [
      "-C",
      src,
      "ls-remote",
      "--exit-code",
      "--heads",
      "origin",
      branch,
    ]);
    if (remote.code === 0) {
      const del = await deps.run("git", ["-C", src, "push", "origin", "--delete", branch]);
      lines.push(
        del.code === 0 ? `deleted origin/${branch}` : `origin/${branch}: ${del.stderr.trim()}`,
      );
    } else {
      lines.push(`origin/${branch} already gone`);
    }
  }
  lines.push(...terminals);
  releaseVscodeSessions(ws);
  return { command, output: lines.filter(Boolean).join("\n"), path: ws, terminals };
}
