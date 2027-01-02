/**
 * `Deps`, everything the PR lifecycle does outside the process, and
 * `defaultDeps`, the real one, with the helpers only it needs.
 */

import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  type ArchetypeRegistry,
  isFixture,
  loadArchetypes,
  loadReposConfig,
  loadServices,
  type ReposConfig,
  type ServicesConfig,
} from "./config.js";
import { daemonStatus } from "./daemon_client.js";
import { readEnvFile } from "./env_file.js";
import { renderGateCompose } from "./generate.js";
import { appInstallationToken } from "./github_app.js";
import type { IssueStatuses } from "./issue_status.js";
import type { IssueTrackerStrategy } from "./issue_trackers/types.js";
import { checkForwardHealth } from "./k8s.js";
import {
  DETACHED_CAPACITY_WAIT_MS,
  GATE_CAPACITY_WAIT_MS,
  grantWaiters,
  idleStopMinutes,
  liveSessions,
  readServicesFromWorkspace,
  runningFeatures,
  startService,
  stop as stopFeature,
  stopIdle,
} from "./lifecycle.js";
import { type PrWatchScheduleState, prWatchScheduleState, type Step } from "./machine_setup.js";
import { execRun, type Run } from "./pr_state.js";
import { branchRegistry, type MergedRegistry, syncRegistry } from "./registry_sync.js";
import {
  commitAndPushRecord,
  ownCodeWorktrees,
  removeWorkspace,
  resolveSessionSource,
  sessionStartDir,
  worktreeSources,
} from "./sandbox.js";
import { portHolders, readHostLoad, readHostMemory, readVmLoad } from "./scheduler_state.js";
import { openTerminalSessions } from "./terminal_sessions.js";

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
  /** Throws when `remove` would refuse *ws* for its code folders' git, so close-out can stop before it moves the issue. */
  checkRemovable: (ws: string) => Promise<unknown>;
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
    checkRemovable: ownCodeWorktrees,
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

export function readEnv(ws: string, key: string): string {
  try {
    return readEnvFile(path.join(ws, ".env"))[key] ?? "";
  } catch {
    return ""; /* unreadable .env */
  }
}

const STATUS_URL = "https://www.githubstatus.com/api/v2/components.json";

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
