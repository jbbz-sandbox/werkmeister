/**
 * werkmeister budget status [--json]
 *
 * The scheduler's budget (proposal 3, SW-181), the features holding a slot, what
 * each running one holds, and what each waiter needs, in admission order (SW-675).
 * The read itself is werkmeister-core's `budgetStatus`, shared with the `budget` tool.
 */

import * as path from "node:path";

import { budgetStatus, type hostLoads, type LoadReading } from "werkmeister-core/budget_status";
import { DOCKER_ANSWER_S } from "werkmeister-core/docker";
import { describeLease } from "werkmeister-core/lifecycle";
import type { SessionStart, SessionStarts } from "werkmeister-core/scheduler_state";

const GIB = 2 ** 30;
const limit = (n: number, unit: string) =>
  Number.isFinite(n) ? `${Number(n.toFixed(1))}${unit}` : "no limit";

/** Each load *reading* beside its *limit*, so neither reads as the other (SW-728, SW-1236); macOS and Windows read the Docker VM (SW-888). */
export function hostLoadText(
  { vm, mac }: Awaited<ReturnType<typeof hostLoads>>,
  platform: NodeJS.Platform = process.platform,
): string {
  const one = (name: string, r: LoadReading) =>
    `${name} load ${r.load === null ? "unknown" : Number(r.load.toFixed(1))} (limit ${r.limit || "off"})`;
  const parts = [one(platform === "linux" ? "host" : "Docker VM", vm)];
  if (mac) parts.push(one("Mac", mac));
  return parts.join(", ");
}

const START_LABEL: Record<SessionStart["state"], string> = {
  waiting: "waiting",
  starting: "starting",
  "needs-person": "needs a person",
  "not-confirmed": "not confirmed",
  started: "started",
  failed: "failed",
};
/** The daemon checks every 30 s, so a list this old means that it isn't. */
const STALE_MS = 2 * 60_000;

/** The wave sessions the daemon still has to open (SW-1763); nothing when there are none. */
function printStarts(starts: SessionStarts | null): void {
  if (!starts) {
    console.log(
      "Wave starts: the saved list can't be read, so nothing starts from it. To drop it: werkmeister budget starts clear",
    );
    return;
  }
  const { entries, paused, checked_at, added_at } = starts;
  if (!entries.length) return;
  console.log(`Wave starts${paused ? " (paused)" : ""}:`);
  for (const [i, e] of entries.entries()) {
    // `needs-person` has the command in its reason.
    const opened = ["starting", "started", "not-confirmed"].includes(e.state);
    const why = e.reason && (e.reason.startsWith("in ") ? ` ${e.reason}` : `: ${e.reason}`);
    const cap = e.state === "waiting" && e.cap !== null ? ` (cap ${e.cap || "off"})` : "";
    const attach = opened && e.attach ? `  attach: ${e.attach}` : "";
    console.log(
      `  ${i + 1}. ${path.basename(e.workspace)}  ${START_LABEL[e.state]}${why}${cap}${attach}`,
    );
  }
  if (!entries.some((e) => e.state === "waiting")) return;
  const now = Date.now();
  // The daemon doesn't check a list with nothing to start, so a new wave gets its own 2 min.
  if (now - Math.max(checked_at ?? 0, added_at ?? 0) > STALE_MS)
    console.log(
      `  ${checked_at === null ? "Not checked yet" : `Last checked ${Math.round((now - checked_at) / 60_000)} min ago`}. ` +
        "Is the daemon running? werkmeister daemon status",
    );
}

export async function run(args: Record<string, unknown>): Promise<void> {
  const { budget, hostLoad, leases, running, order, json } = await budgetStatus();
  if (args.json) {
    console.log(JSON.stringify(json));
    return;
  }

  const silent = json.docker_silent;
  if (silent)
    console.log(
      `Docker isn't answering (no reply in ${DOCKER_ANSWER_S} s), so what runs is unknown. If it stays this way, ` +
        "restart Docker. A restart stops every workspace's containers.",
    );
  // With no `budget.memory` the limit comes from Docker, so "no limit" would be wrong here.
  const memory =
    silent && !Number.isFinite(budget.memory) ? "unknown" : limit(budget.memory / GIB, " GiB");
  console.log(
    `Budget: ${memory} memory, ${limit(budget.cpus, " CPUs")}, ` +
      `${hostLoadText(hostLoad)}, preemption ${budget.preempt ? "on" : "off"}`,
  );
  const { sessions } = json;
  console.log(
    `Sessions: ${sessions.live} ${sessions.limit ? `of ${sessions.limit}` : "(no limit)"}`,
  );
  printStarts(json.starts);
  const held = Object.entries(leases).sort(([, a], [, b]) => a.slot - b.slot);
  console.log(held.length ? "Slots:" : "Slots: none held");
  for (const [feature, lease] of held)
    console.log(`  ${lease.slot}  ${feature}${lease.workspace ? `  ${lease.workspace}` : ""}`);
  if (!running) console.log("Running: docker unavailable");
  else console.log(running.length ? "Running:" : "Running: none");
  for (const l of [...(running ?? [])].sort((a, b) => b.cost.cpus - a.cost.cpus))
    console.log(`  ${describeLease(l)}`);
  console.log(order.length ? "Waiting:" : "Waiting: none");
  for (const w of order) {
    const what = w.services
      ? `${w.services.join(", ")}${w.gate ? " for a running feature" : ""}`
      : "whole feature";
    const need = w.cost
      ? ` (${Number(w.cost.cpus.toFixed(1))} CPUs, ${(w.cost.memory / GIB).toFixed(1)} GiB)`
      : "";
    const waited = w.waitedMs
      ? `  waited ${Math.round(w.waitedMs / 60_000)} min${w.holds ? ", gets the next free room" : ""}`
      : "";
    console.log(`  ${w.position}. ${w.feature}  ${what}${need}${waited}`);
  }
}
