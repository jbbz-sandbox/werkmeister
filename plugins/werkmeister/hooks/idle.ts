import type { EngineInterface } from "claude-code";

/** This long with no prompt, turn or press, and the session's status timers slow down (SW-1305). */
export const IDLE_MS = 5 * 60_000;

let activeAt: number | null = null;

async function idle($: EngineInterface): Promise<boolean> {
  const now = await $.clock.now();
  activeAt ??= now;
  if (now - activeAt < IDLE_MS) return false;
  // The one long quiet that is work: a turn can run for an hour without a prompt.
  return !(await $.state.get({ plugin: "werkmeister", key: "turnRunning" })).value;
}

/** A prompt, a turn or a press. True when the session had been idle, so what it shows may be old. */
export async function active($: EngineInterface): Promise<boolean> {
  const was = await idle($);
  activeAt = await $.clock.now();
  return was;
}

/** One timer's count of the fires it let pass. */
export type Fires = { skipped: number };

/** Whether a timer's fire should run: every one in a session in use, only each *n*th in an idle one. */
export async function due($: EngineInterface, fires: Fires, n: number): Promise<boolean> {
  if ((await idle($)) && ++fires.skipped < n) return false;
  fires.skipped = 0;
  return true;
}
