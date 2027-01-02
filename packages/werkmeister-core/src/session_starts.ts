/**
 * The agent sessions of a wave that still have to open (SW-1763), in rank order. `/next-wave` hands the list
 * over once; the daemon's {@link startsPass} then opens them one at a time as room comes free, so the wave goes
 * on after the session that planned it has closed. Every change to the list holds the `starts` lock.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { focusWorkspaces, sessionsFull } from "./budget_status.js";
import { workspacesRoot } from "./config.js";
import { dockerSilent } from "./docker.js";
import { readEnvFile } from "./env_file.js";
import { SandboxError } from "./errors.js";
import type { Launcher } from "./launcher.js";
import { runningLeases } from "./lifecycle.js";
import { sandboxLock } from "./locks.js";
import { lifecycleOf } from "./pr_state.js";
import { openStart, sessionLive } from "./sandbox.js";
import type { Budget } from "./scheduler.js";
import { schedulerOp } from "./scheduler_client.js";
import {
  dequeue,
  type Fit,
  fitsNow,
  loadBudget,
  readQueue,
  readStarts,
  type SessionStart,
  type SessionStarts,
  sessionsLimit,
  writeStarts,
} from "./scheduler_state.js";

/** How long an opened window may take to show a session before the list says so. */
const CONFIRM_MS = 60_000;
/** How long an opened window keeps its slot with no session: as long as its room stays reserved (`RESERVED_MS`). */
const HOLD_MS = 10 * 60_000;
const GIB = 2 ** 30;

const NOT_CHECKED = "not checked yet";
const PAUSED = "the list is paused";

const nameOf = (e: SessionStart) => path.basename(e.workspace);
const refuse = (message: string) => new SandboxError(message, "STARTS");

/** Under `schedulerOp`'s 120 s, so a change held up by a check fails here, with nothing saved. */
const locked = <T>(fn: () => Promise<T> | T): Promise<T> =>
  sandboxLock("starts", fn, { timeout: 60 });

/**
 * Lists the agent sessions the werkmeister daemon still has to open, in start order, with why each one waits.
 * Sessions it has opened stay listed until the next wave is added. Reads a file in-process and starts nothing.
 *
 * @returns The saved list; empty when nothing was ever added.
 * @throws {@link SandboxError} with the code `STARTS_UNREADABLE` when the saved list can't be read.
 *
 * @example
 * ```ts
 * import { sessionStarts } from "werkmeister-core/sdk";
 *
 * for (const e of (await sessionStarts()).entries) console.log(e.workspace, e.state, e.reason);
 * ```
 */
export async function sessionStarts(): Promise<SessionStarts> {
  return readStarts();
}

/** The real paths of *dirs*, when the daemon may open a session in each; else throws a `STARTS` error. */
async function startable(dirs: string[]): Promise<string[]> {
  const focus = (await focusWorkspaces()).map((d) => fs.realpathSync(d));
  return dirs.map((dir) => {
    let real: string;
    try {
      real = fs.realpathSync(dir);
    } catch {
      throw refuse(`No workspace at ${dir}`);
    }
    const name = path.basename(real);
    if (path.dirname(real) !== fs.realpathSync(workspacesRoot()))
      throw refuse(`${dir} isn't a folder directly under ${workspacesRoot()}`);
    // The name goes to a shell script, tmux and `claude --remote-control`, which reads a leading dash as an option.
    if (!/^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(name))
      throw refuse(
        `${name} can't be opened by the daemon: its name may have only letters, digits, ".", "_" and "-", ` +
          "and not start with a dash",
      );
    // An unlabelled session is never counted, so the cap would not hold for it.
    if (!focus.includes(real))
      throw refuse(
        `${name} isn't labelled focus, so it wouldn't count toward the session limit ` +
          "(to label it: werkmeister workspace init --labels focus)",
      );
    const { state } = lifecycleOf(real);
    if (state === "closed-out" || state === "abandoned")
      throw refuse(`${name} is ${state}, so there is nothing to start`);
    return real;
  });
}

/**
 * Put *workspaces* (folders) at the end of the list, in order. One that is on it already keeps its place, takes the
 * new *cap* and *launcher*, and waits again if it had failed or was never confirmed. Returns the saved list and the
 * names left out because they already have a live session.
 */
export function addStarts(
  workspaces: string[],
  launcher: Launcher,
  cap: number | null,
): Promise<{ starts: SessionStarts; live: string[] }> {
  return schedulerOp("starts-add", { workspaces, launcher, cap }, () =>
    locked(async () => {
      const starts = readStarts();
      const dirs = new Set(
        await startable(workspaces).catch((e: Error) => {
          throw refuse(`${e.message}. Nothing was added.`);
        }),
      );
      starts.added_at = Date.now();
      starts.entries = starts.entries.filter((e) => e.state !== "started");
      const live: string[] = [];
      for (const workspace of dirs) {
        const entry = starts.entries.find((e) => e.workspace === workspace);
        // Its window is opening: waiting again would open a second one.
        if (entry?.state === "starting") continue;
        if (await sessionLive(workspace)) {
          live.push(path.basename(workspace));
          continue;
        }
        const fresh: SessionStart = {
          workspace,
          launcher,
          cap,
          state: "waiting",
          reason: starts.paused ? PAUSED : NOT_CHECKED,
          launched_at: null,
        };
        if (entry) starts.entries[starts.entries.indexOf(entry)] = fresh;
        else starts.entries.push(fresh);
      }
      writeStarts(starts);
      return { starts, live };
    }),
  );
}

/** Take the workspace named *name* off the list. Never closes a session. */
export function removeStart(name: string): Promise<SessionStarts> {
  return schedulerOp("starts-remove", { workspaces: [name] }, () =>
    locked(() => {
      const starts = readStarts();
      const entry = starts.entries.find((e) => nameOf(e) === name);
      if (!entry) throw refuse(`${name} isn't on the list of wave starts.`);
      // Its slot would read as free just before its session takes it.
      if (entry.state === "starting")
        throw refuse(`${name} is starting right now. Try again in a minute.`);
      starts.entries = starts.entries.filter((e) => e !== entry);
      writeStarts(starts);
      return starts;
    }),
  );
}

export function pauseStarts(paused: boolean): Promise<SessionStarts> {
  return schedulerOp("starts-pause", { paused }, () =>
    locked(() => {
      const starts = readStarts();
      starts.paused = paused;
      for (const e of starts.entries)
        if (e.state === "waiting") e.reason = paused ? PAUSED : NOT_CHECKED;
      writeStarts(starts);
      return starts;
    }),
  );
}

/** Empty the list, except for a window that is opening. The one change that may replace an unreadable file. */
export function clearStarts(): Promise<SessionStarts> {
  return schedulerOp("starts-clear", {}, () =>
    locked(() => {
      let starts: SessionStarts = { paused: false, checked_at: null, added_at: null, entries: [] };
      try {
        starts = readStarts();
      } catch (e) {
        if (!(e instanceof SandboxError && e.code === "STARTS_UNREADABLE")) throw e;
      }
      starts.entries = starts.entries.filter((e) => e.state === "starting");
      writeStarts(starts);
      return starts;
    }),
  );
}

/** Bring *e* up to date with the session in its folder, if any. */
async function look(e: SessionStart, now: number, platform: NodeJS.Platform): Promise<void> {
  if (!fs.existsSync(e.workspace)) {
    Object.assign(e, { state: "failed", reason: "its folder is gone", launched_at: null });
    return;
  }
  const live = await sessionLive(e.workspace);
  if (live?.startsWith("session ")) {
    // Where it opened ("in Terminal") stays true; any other reason is over.
    if (!e.reason.startsWith("in ")) e.reason = "";
    e.state = "started";
  } else if (live) {
    e.state = "needs-person";
    const how = platform !== "darwin" && e.attach ? `: ${e.attach}` : " in its window";
    e.reason = `open but hasn't begun, probably at Claude Code's trust prompt: answer it${how}`;
    // Opened by hand, maybe: once it has been seen open, this list never opens another.
    e.launched_at ??= now;
  } else if (e.launched_at !== null) {
    if (now - e.launched_at >= CONFIRM_MS) {
      e.state = "not-confirmed";
      e.reason = `no session after ${CONFIRM_MS / 1000} s`;
    } else if (e.state !== "starting") {
      // Seen open at its trust prompt, then closed again.
      e.state = "starting";
      e.reason = "its window closed before the session began";
    }
  }
}

function needText(fit: Fit, budget: Budget): string {
  const cpus = Number.isFinite(budget.cpus) ? `${Number(fit.cost.cpus.toFixed(1))} CPUs, ` : "";
  return `needs ${cpus}${(fit.cost.memory / GIB).toFixed(1)} GiB`;
}

const featureOf = (workspace: string) =>
  readEnvFile(path.join(workspace, ".env"))["FEATURE"] || path.basename(workspace);

/** Whether *e* may open now. A yes has reserved its room, as `budget fits` does. */
async function roomFor(
  e: SessionStart,
  held: string[],
): Promise<{ kind: Fit["kind"]; reason: string }> {
  const wait = (reason: string) => ({ kind: "wait" as const, reason });
  const full = await sessionsFull(e.workspace, e.cap ?? sessionsLimit(), held);
  if (full) return wait(`sessions ${full.live} of ${full.limit}`);
  const running = (await dockerSilent()) ? null : runningLeases();
  if (!running) return wait("Docker isn't answering");
  const budget = await loadBudget();
  const fit = await fitsNow(featureOf(e.workspace), e.workspace, running, budget);
  const need = needText(fit, budget);
  if (fit.kind === "never-fits")
    return { kind: fit.kind, reason: `${need}, more than the whole budget` };
  if (fit.load)
    return wait(
      `Mac load ${Number(fit.load.load.toFixed(1))} is over ${fit.load.limit} (budget.host_load_mac)`,
    );
  if (fit.kind === "wait" && fit.queued)
    return wait(
      fit.queued === 1
        ? "1 workspace waits for room first"
        : `${fit.queued} workspaces wait for room first`,
    );
  return { kind: fit.kind, reason: `${need}, not free yet` };
}

async function open(
  e: SessionStart,
  starts: SessionStarts,
  now: number,
  platform: NodeJS.Platform,
): Promise<void> {
  e.state = "starting";
  e.launched_at = now;
  e.reason = "";
  // Saved before the window opens: a daemon that dies in between must not open a second one.
  writeStarts(starts);
  try {
    const { where, attach } = await openStart(e.workspace, e.launcher, platform);
    e.reason = where;
    if (attach) e.attach = attach;
  } catch (err) {
    e.state = "failed";
    e.launched_at = null;
    e.reason = (err as Error).message;
    // Give its room back to the next one, unless a `feature up` of its own waits in the queue.
    try {
      const feature = featureOf(e.workspace);
      if (!readQueue().includes(feature)) await dequeue(feature);
    } catch {
      // The list must still show why the start failed; the reservation ends by itself.
    }
  }
}

/** Open *e* when there is room, else say why not. Returns whether the ones behind it wait for it. */
async function turn(
  e: SessionStart,
  held: string[],
  starts: SessionStarts,
  now: number,
  platform: NodeJS.Platform,
): Promise<boolean> {
  let room: Awaited<ReturnType<typeof roomFor>>;
  try {
    // Again, since `add` may be hours ago: the folder or its label can have changed.
    const [real] = await startable([e.workspace]);
    if (real !== e.workspace) throw refuse(`${nameOf(e)} is now a link to another folder`);
    room = await roomFor(e, held);
  } catch (err) {
    e.reason = (err as Error).message;
    // Any other error may pass, so it is tried again, without holding up the rest.
    if (err instanceof SandboxError && err.code === "STARTS") e.state = "failed";
    return false;
  }
  if (room.kind === "admit") await open(e, starts, now, platform);
  else {
    e.reason = room.reason;
    if (room.kind === "never-fits") e.state = "failed";
  }
  return e.state !== "failed";
}

/**
 * One check of the list, by the daemon: update each entry from the sessions that run, then open at most one more
 * session when there is room. It holds the `starts` lock throughout, so a person's change is before it or after it.
 */
export function startsPass(
  now: number = Date.now(),
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  return locked(async () => {
    const starts = readStarts();
    const pending = starts.entries.filter((e) => e.state !== "started");
    if (!pending.length) return;
    starts.checked_at = now;
    for (const e of pending) await look(e, now, platform);

    const opening = pending.find((e) => e.state === "starting");
    const held = pending
      .filter((e) => e.state === "not-confirmed" && now - (e.launched_at ?? 0) < HOLD_MS)
      .map((e) => e.workspace);
    let ahead = opening;
    for (const e of pending) {
      if (e.state !== "waiting") continue;
      if (starts.paused) e.reason = PAUSED;
      else if (ahead) e.reason = `after ${nameOf(ahead)}`;
      else if (!(await turn(e, held, starts, now, platform))) continue;
      ahead = e;
    }
    writeStarts(starts);
  });
}
