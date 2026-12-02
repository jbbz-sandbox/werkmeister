/**
 * A line a minute while `pr gate` / `pr open` wait or run a row (SW-1264): a silent wait read as a
 * stall, and the 10-minute no-writes rule stopped a healthy run that would have lost its queue place.
 */

import { envVar, isFixture } from "./config.js";
import { info } from "./reporter.js";

/** How often a long wait says it is still waiting. */
export const HEARTBEAT_MS = 60_000;

/**
 * {@link HEARTBEAT_MS}, or `WERKMEISTER_HEARTBEAT_MS` when it is a positive number and
 * `WERKMEISTER_FIXTURE=1`, so a fixture run sees lines in seconds. Never a user setting.
 */
export function heartbeatMs(): number {
  const ms = Number(envVar("HEARTBEAT_MS"));
  return isFixture() && ms > 0 ? ms : HEARTBEAT_MS;
}

/** `<n> s` under a minute, else `<n> min` (whole minutes, rounded down). */
export function elapsedText(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min`;
}

/**
 * Every *everyMs*, `info(line(elapsedMs))`, elapsedMs counted from this call. The timer is unref'd,
 * so it never keeps the process alive.
 *
 * @returns The function that stops it; call it in a `finally`.
 */
export function startHeartbeat(
  line: (elapsedMs: number) => string,
  everyMs: number = heartbeatMs(),
): () => void {
  const start = Date.now();
  const timer = setInterval(() => info(line(Date.now() - start)), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
