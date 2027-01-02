/**
 * The scheduler's budget, the features holding a slot, what each running one holds, and what
 * each waiter needs, in admission order (SW-675): one read for `werkmeister budget status` and
 * the daemon's `budget` tool (SW-1006), so the two never disagree.
 */

import * as fs from "node:fs";
import os from "node:os";
import { readWaiting } from "./agent_state.js";
import { slotFreedBy } from "./check_in.js";
import { workspacesRoot } from "./config.js";
import { dockerSilent } from "./docker.js";
import { runningLeases } from "./lifecycle.js";
import { withReporter } from "./reporter.js";
import { listWorkspaces, sessionLive } from "./sandbox.js";
import { headCanWaitOut, queueOrder, STARVE_MS } from "./scheduler.js";
import { waitingQueue } from "./scheduler_client.js";
import {
  featureCost,
  hostLoadLimit,
  hostLoadMacLimit,
  loadBudget,
  readLeases,
  readQueue,
  readStarts,
  readVmLoad,
  type SessionStarts,
  sessionsLimit,
  waiters,
} from "./scheduler_state.js";

const VM_READ_MS = 5 * 60_000;
let vmRead: { at: number; read: Promise<{ load: number[]; cores: number } | null> } | undefined;
let vmCores: number | undefined;

/**
 * The Docker VM's load and cores, read at most once every 5 minutes: `readVmLoad` runs a container, which is
 * itself load, and the pane polls the `budget` tool every 30 s (SW-1028, SW-1256). A failed read keeps the last good core count.
 */
function vmReading(): Promise<{ load: number[]; cores: number } | null> {
  if (!vmRead || Date.now() - vmRead.at > VM_READ_MS)
    vmRead = {
      at: Date.now(),
      read: readVmLoad().then((r) => {
        if (r) vmCores = r.cores;
        return r;
      }),
    };
  return vmRead.read;
}

/** A 1-min load reading (null: unreadable) beside its limit (0: off). */
export interface LoadReading {
  load: number | null;
  limit: number;
}

/**
 * The limits and the loads they gate (SW-1236): *vm* is the Docker VM's (the host's on Linux), which
 * with-temp-home and setup starts wait on; *mac* the Mac's own, which admission waits on, null off macOS.
 */
export async function hostLoads(
  platform: NodeJS.Platform = process.platform,
): Promise<{ vm: LoadReading; mac: LoadReading | null }> {
  // macOS and Windows read the Docker VM and scale its limit by the VM's cores, as the wait does (SW-888).
  const inVm = platform === "darwin" || platform === "win32";
  const r = inVm ? await vmReading() : { load: os.loadavg(), cores: os.availableParallelism() };
  const cores = (inVm ? (r?.cores ?? vmCores) : r?.cores) || os.availableParallelism();
  return {
    vm: { load: r ? r.load[0] : null, limit: hostLoadLimit(cores) },
    mac: platform === "darwin" ? { load: os.loadavg()[0], limit: hostLoadMacLimit() } : null,
  };
}

/**
 * How many focus-workspace sessions run on this machine, beside the most it should run.
 *
 * @example
 * ```ts
 * import { resolveWorkspaceDir, type SessionCount, sessionsFull } from "werkmeister-core/sdk";
 *
 * const full: SessionCount | null = await sessionsFull(await resolveWorkspaceDir("my-workspace"));
 * if (full) console.log(`sessions ${full.live} of ${full.limit}`);
 * ```
 */
export interface SessionCount {
  /** Focus workspaces with a live session, leaving out those whose PRs are all open (not a draft) or merged. */
  live: number;
  /** `budget.sessions` in the machine config, 4 when it isn't set; 0 means no limit. */
  limit: number;
}

/** The workspaces labelled `focus`; none when there is no workspaces root yet. */
export async function focusWorkspaces(): Promise<string[]> {
  if (!fs.existsSync(workspacesRoot())) return [];
  // Silent: it warns, once per file, about a stray pr-*.md in any workspace, and stdout may be carrying `--json`.
  const { workspaces } = await withReporter({ emit() {}, passthrough: false }, listWorkspaces);
  return workspaces.filter((w) => w.labels.includes("focus")).map((w) => w.path);
}

/** The sessions that use a slot, by the rule `internal session-live` prints (SW-1651). */
async function slotsUsed(dirs: string[]): Promise<number> {
  const used = await Promise.all(
    // slotFreedBy first: it only reads files, while sessionLive can cost a `ps` and an `lsof`.
    dirs.map(async (d) => !(await slotFreedBy(d)) && Boolean(await sessionLive(d))),
  );
  return used.filter(Boolean).length;
}

/**
 * Whether starting a session in a workspace would go over this machine's session limit
 * (`budget.sessions`). It counts the live sessions in workspaces labelled `focus`. A workspace
 * whose PRs are all open (not a draft) or merged doesn't count, because its session only waits
 * for review or the release. Runs in-process and starts nothing.
 *
 * @param dir - The workspace folder, e.g. from {@link resolveWorkspaceDir}.
 * @param limit - The limit to check against instead of `budget.sessions`; 0 means no limit.
 * @param held - Workspace folders whose session was opened but hasn't appeared yet; each counts as one.
 * @returns The {@link SessionCount} when the limit is reached. Null when there is room or no
 *   limit, and when the start would add no counted session: the workspace isn't labelled
 *   `focus`, its PRs are all open (not a draft) or merged, or it already has a live session.
 *
 * @example
 * ```ts
 * import { resolveWorkspaceDir, sessionsFull } from "werkmeister-core/sdk";
 *
 * const full = await sessionsFull(await resolveWorkspaceDir("my-workspace"));
 * console.log(full ? `${full.live} of ${full.limit} sessions already run` : "room for one more");
 * ```
 */
export async function sessionsFull(
  dir: string,
  limit: number = sessionsLimit(),
  held: string[] = [],
): Promise<SessionCount | null> {
  if (!limit) return null;
  const focus = await focusWorkspaces();
  const real = fs.realpathSync(dir);
  if (!focus.some((d) => fs.realpathSync(d) === real)) return null;
  if ((await slotFreedBy(dir)) || (await sessionLive(dir))) return null;
  // Left out of the count, then added: one that appears between the two reads must not count twice.
  const live =
    (await slotsUsed(focus.filter((d) => !held.includes(fs.realpathSync(d))))) + held.length;
  return live >= limit ? { live, limit } : null;
}

/** The saved wave starts, or null when the file can't be read: the rest of the status still shows. */
function startsOrNull(): SessionStarts | null {
  try {
    return readStarts();
  } catch {
    return null;
  }
}

export async function budgetStatus() {
  // Side by side: the VM read has its own 4 s limit, so a silent Docker costs 5 s in all (SW-1561).
  const [silent, hostLoad, live] = await Promise.all([
    dockerSilent(),
    hostLoads(),
    focusWorkspaces().then(slotsUsed),
  ]);
  const sessions: SessionCount = { live, limit: sessionsLimit() };
  const budget = await loadBudget(silent ? async () => ({}) : undefined);
  // A snapshot for display: no `allocate` lock, so a lease taken mid-read shows next time.
  const leases = readLeases();
  // The daemon reads Docker too, so a silent one would hold its answer.
  const waiting = silent ? readQueue() : await waitingQueue();
  const running = silent ? null : runningLeases();
  const order = queueOrder(waiters(waiting, running ?? [])).map((w, i) => {
    const ws = leases[w.feature]?.workspace;
    const services = (ws && readWaiting(ws)?.services) || null;
    const cost = ws ? featureCost(ws, services ?? undefined) : null;
    // The head the queue holds for: as admit() and capacityWait have it (SW-701, SW-903).
    const holds =
      i === 0 && w.waitedMs >= STARVE_MS && !w.parked && headCanWaitOut(budget, running ?? [], w);
    return { ...w, position: i + 1, services, cost, holds };
  });

  // JSON has no Infinity: an unlimited value is null.
  const n = (v: number) => (Number.isFinite(v) ? v : null);
  const json = {
    budget: { memory: n(budget.memory), cpus: n(budget.cpus), preempt: budget.preempt },
    sessions,
    starts: startsOrNull(),
    host_load: hostLoad,
    docker_silent: silent,
    leases,
    waiting,
    running:
      running?.map((l) => ({
        feature: l.feature,
        cpus: l.cost.cpus,
        memory: l.cost.memory,
        rank: l.rank,
        busy: l.busy,
      })) ?? null,
    waiters: order.map((w) => ({
      feature: w.feature,
      position: w.position,
      services: w.services,
      cpus: w.cost?.cpus ?? null,
      memory: w.cost?.memory ?? null,
      waited_ms: w.waitedMs,
      gate: w.gate,
    })),
  };
  return { budget, hostLoad, leases, running, order, json };
}
