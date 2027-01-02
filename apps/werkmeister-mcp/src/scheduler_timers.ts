import { grantAfterLoadDrop } from "werkmeister-core/lifecycle";
import { startsPass } from "werkmeister-core/session_starts";

import type { RestartGuard } from "./lib/self_restart.js";

/** How often the daemon checks the wave starts (SW-1763). Test knob. */
const STARTS_MS = Number(process.env.WERKMEISTER_DAEMON_STARTS_MS) || 30_000;

/** The scheduler's own checks, for as long as the daemon runs: waiters held by load, and wave sessions to open. */
export function startSchedulerTimers(guard: RestartGuard, onError: (err: unknown) => void): void {
  setInterval(() => grantAfterLoadDrop(), 60_000).unref();
  let checking = false;
  setInterval(() => {
    // Docker or a launcher can hold a check past 30 s.
    if (checking) return;
    checking = true;
    // Tracked, so a build restart can't cut a start in half.
    guard
      .track(() => startsPass())
      .catch(onError)
      .finally(() => {
        checking = false;
      });
  }, STARTS_MS).unref();
}
