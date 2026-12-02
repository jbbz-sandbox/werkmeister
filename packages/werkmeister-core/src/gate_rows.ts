/**
 * The memory gate test rows in flight hold, across every workspace on the machine (SW-1351).
 * Admission prices each container once, at its reservation; a test row then grows toward its limit,
 * and two gates that each passed the start-time memory check ran rows together until Claude Code
 * killed one for low memory. One file per running row under `<home>/gate-rows`: the container's compose
 * memory limit and the gate's pid, touched each minute. A file over 3 min old, or whose pid is gone,
 * is a killed gate's and counts nothing.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { sandboxHome } from "./config.js";
import { elapsedText, startHeartbeat } from "./heartbeat.js";
import { info } from "./reporter.js";
import { parseSize } from "./scheduler.js";
import { composeServices, freeMemoryLimit } from "./scheduler_state.js";

const STALE_MS = 3 * 60_000;
const BEAT_MS = 60_000;
const POLL_MS = 15_000;
// As the Mac-load wait before the row (SW-1361): a gate runs in the background.
const WAIT_MS = 10 * 60_000;
const GIB = 2 ** 30;

const dir = () => path.join(sandboxHome(), "gate-rows");
const fileOf = (container: string) => path.join(dir(), `${container}.json`);
const gib = (n: number) => `${(n / GIB).toFixed(1)} GiB`;

/** *container*'s compose `limits.memory` in *workspace*'s compose.yml, in bytes; 0 when it sets none. */
export function rowMemory(workspace: string, container: string): number {
  const svc = Object.values(composeServices(workspace)).find(
    (s) => s?.["container_name"] === container,
  );
  const mem = svc?.["deploy"]?.["resources"]?.["limits"]?.["memory"];
  return mem === undefined ? 0 : parseSize(mem);
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it runs as another user, so it is alive.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Bytes the other live rows hold, *container*'s own file aside. */
export function othersReserved(container: string, now = Date.now()): number {
  let names: string[];
  try {
    names = fs.readdirSync(dir());
  } catch {
    return 0;
  }
  let sum = 0;
  for (const name of names) {
    if (name === `${container}.json`) continue;
    try {
      const file = path.join(dir(), name);
      if (now - fs.statSync(file).mtimeMs > STALE_MS) continue;
      const r = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Number.isFinite(r.memory) && Number.isInteger(r.pid) && alive(r.pid)) sum += r.memory;
    } catch {
      // A half-written or just-removed file counts nothing.
    }
  }
  return sum;
}

/** Hold *memory* for *container*'s row until the returned release runs; a write that fails holds nothing. */
export function reserveRow(container: string, memory: number): () => void {
  const file = fileOf(container);
  try {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ memory, pid: process.pid }));
  } catch {
    // An unwritable home must not fail the gate: the row runs unreserved, as before SW-1351.
    return () => {};
  }
  const beat = setInterval(() => {
    try {
      const now = new Date();
      fs.utimesSync(file, now, now);
    } catch {
      // removed under it: release clears the beat
    }
  }, BEAT_MS);
  beat.unref();
  return () => {
    clearInterval(beat);
    fs.rmSync(file, { force: true });
  };
}

/**
 * Before *container*'s row, which may grow to *need* bytes: while other gates' rows hold reservations, wait,
 * up to 10 min, while available memory less those reservations and *need* would fall under
 * `budget.free_memory` (0 is off). With no other row running it never waits. Returns why
 * the row should not run when the wait is spent, else null, and how long it waited.
 */
export async function waitForRowMemory(
  container: string,
  need: number,
  hostMemory: () => { free: number; total: number },
  sleep: (ms: number) => Promise<unknown>,
): Promise<{ short: string | null; waitedMs: number }> {
  const pct = freeMemoryLimit();
  const shortNow = () => {
    let mem: { free: number; total: number };
    try {
      mem = hostMemory();
    } catch {
      return null; // unreadable memory is not low, as lowMemory reads it
    }
    const others = othersReserved(container);
    // A gate alone keeps the start-time check alone: its own container's use is already in *free* (review).
    if (!others) return null;
    const floor = (mem.total * pct) / 100;
    return mem.free - others - need >= floor
      ? null
      : `${gib(mem.free)} available, other gates' test rows hold ${gib(others)}, this row needs ${gib(need)}, under budget.free_memory ${pct}%`;
  };
  if (!pct || !need) return { short: null, waitedMs: 0 };
  let short = shortNow();
  if (!short) return { short, waitedMs: 0 };
  info(`waiting up to ${WAIT_MS / 60_000} min for memory before the test row: ${short}`);
  let waitedMs = 0;
  // SW-1264: a line a minute, with the latest shortfall; *short* is only null once the loop ends.
  const stop = startHeartbeat(
    (ms) =>
      `still waiting for memory before the test row: ${short}, ${elapsedText(ms)} so far, ` +
      `up to ${Math.max(0, Math.round((WAIT_MS - ms) / 60_000))} min left`,
  );
  try {
    while (short && waitedMs < WAIT_MS) {
      await sleep(POLL_MS);
      waitedMs += POLL_MS;
      short = shortNow();
    }
  } finally {
    stop();
  }
  return { short, waitedMs };
}
