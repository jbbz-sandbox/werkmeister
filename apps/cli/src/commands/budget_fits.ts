/**
 * werkmeister budget fits <workspace> [--sessions <n>] [--wait] [--json]
 *
 * Would this workspace's `feature up` be admitted now, with nobody queued (SW-1220), and its session stay within
 * `budget.sessions` (SW-1485)? A fit reserves its cost for 10 minutes or until its containers run, so next-wave's
 * next check counts a session that hasn't reached `feature up` yet. Exit 0 fits, 75 not now, 1 never fits or can't tell.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sessionsFull } from "werkmeister-core/budget_status";
import { resolveWorkspace } from "werkmeister-core/config";
import { capacityWait, runningLeases } from "werkmeister-core/lifecycle";
import { fitsNow, loadBudget } from "werkmeister-core/scheduler_state";
import { loadDotenv } from "../lib/dotenv.js";

const GIB = 2 ** 30;
/** Tests shorten it; not a user setting. */
const pollMs = () => Number(process.env.WERKMEISTER_FITS_POLL_MS) || 30_000;

/** A path names the workspace; its `.env` FEATURE is the lease key `feature up` uses. Else a feature name. */
function target(arg: string): { feature: string; workspace: string } {
  if (arg.includes(path.sep) || fs.existsSync(arg)) {
    const workspace = path.resolve(arg);
    return { feature: loadDotenv(workspace)["FEATURE"] || path.basename(workspace), workspace };
  }
  return { feature: arg, workspace: resolveWorkspace(arg) };
}

export async function run(args: Record<string, unknown>): Promise<void> {
  const { feature, workspace } = target(String(args.workspace));
  if (!fs.existsSync(workspace)) {
    console.error(`No workspace for '${feature}' at ${workspace}`);
    process.exit(1);
  }
  let last = "";
  for (;;) {
    // Before fitsNow, which reserves room when it fits: a start held here must hold none (SW-1485).
    const sessions = await sessionsFull(workspace, args.sessions as number | undefined);
    if (sessions) {
      const text = `doesn't fit yet: sessions ${sessions.live} of ${sessions.limit}`;
      if (text !== last)
        console.log(
          args.json
            ? JSON.stringify({ feature, workspace, fits: false, kind: "sessions", sessions })
            : text,
        );
      last = text;
      if (!args.wait) process.exit(75);
      await delay(pollMs());
      continue;
    }
    const running = runningLeases();
    if (!running) {
      console.error("Docker unavailable: can't price the running features");
      process.exit(1);
    }
    const budget = await loadBudget();
    let fit = await fitsNow(feature, workspace, running, budget);
    let why = "";
    if (fit.kind === "wait") {
      why = await capacityWait(feature, fit.position || 1, false, fit.cost);
      // SW-1321: the why reads the state again, so room freed since fitsNow's read would print a "doesn't fit"
      // showing free room. A second check that fits has reserved its room, so it is the answer: going round again
      // could hold that room behind a session limit reached since (SW-1485).
      const again = await fitsNow(feature, workspace, runningLeases() ?? running, budget);
      if (again.fits) fit = again;
    }
    const need = `${Number.isFinite(budget.cpus) ? `${Number(fit.cost.cpus.toFixed(1))} CPUs, ` : ""}${(fit.cost.memory / GIB).toFixed(1)} GiB`;
    let text: string;
    if (fit.fits)
      text = `fits: ${feature} (needs ${need}); reserved for 10 min or until its containers run`;
    else if (fit.kind === "never-fits")
      text = `never fits: ${feature} needs ${need}, more than the whole budget`;
    else {
      // Its "Exit 75 … rerun" line is `feature up`'s advice; --wait reruns by itself.
      const lines = why
        .split("\n")
        .filter((l) => !l.startsWith("Exit 75"))
        .map((l) => `  ${l}`);
      if (fit.queued && !why.includes("behind "))
        lines.push(`  ${fit.queued} waiting in the queue: fits waits for it to empty`);
      text = [`doesn't fit: ${feature}`, ...lines].join("\n");
    }
    if (text !== last) {
      console.log(
        args.json
          ? JSON.stringify({
              feature,
              workspace,
              fits: fit.fits,
              kind: fit.kind,
              cpus: fit.cost.cpus,
              memory: fit.cost.memory,
              position: fit.position,
              queued: fit.queued,
              load: fit.load,
            })
          : text,
      );
      last = text;
    }
    if (fit.fits) return;
    if (fit.kind === "never-fits") process.exit(1);
    if (!args.wait) process.exit(75);
    await delay(pollMs());
  }
}
