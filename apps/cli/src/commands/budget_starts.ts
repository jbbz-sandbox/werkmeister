/**
 * werkmeister budget starts <add|remove|pause|resume|clear> [<workspace>...] [--cap <n>]
 *
 * The wave's sessions that the daemon still has to open (SW-1763): next-wave hands them over with `add`, in rank
 * order, and the daemon opens each one when there is room. Exit 0 done, 1 refused with nothing changed, 3 saved but
 * no daemon runs, so nothing starts yet.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { workspacesRoot } from "werkmeister-core/config";
import { daemonStatus } from "werkmeister-core/daemon_client";
import { SandboxError } from "werkmeister-core/errors";
import { claudeLauncher } from "werkmeister-core/launcher";
import { addStarts, clearStarts, pauseStarts, removeStart } from "werkmeister-core/session_starts";

/** What each action takes, and how many of them are allowed. */
const TAKES = {
  add: ["one or more workspaces", (n: number) => n > 0],
  remove: ["one workspace", (n: number) => n === 1],
  pause: ["no workspace", (n: number) => n === 0],
  resume: ["no workspace", (n: number) => n === 0],
  clear: ["no workspace", (n: number) => n === 0],
} as const;

const waiting = (starts: { entries: { state: string }[] }) =>
  starts.entries.filter((e) => e.state === "waiting").length;

async function needDaemon(): Promise<void> {
  if (await daemonStatus()) return;
  console.error(
    "Saved, but the werkmeister daemon isn't running, so nothing starts until it does: werkmeister infra connect",
  );
  process.exitCode = 3;
}

export async function run(args: Record<string, unknown>): Promise<void> {
  const action = args.action as keyof typeof TAKES;
  const workspaces = args.workspaces as string[];
  const [takes, ok] = TAKES[action];
  if (!ok(workspaces.length))
    throw new SandboxError(`budget starts ${action} takes ${takes}.`, "ARGS");
  if (action !== "add" && args.cap !== null)
    throw new SandboxError("--cap goes with budget starts add.", "ARGS");

  if (action === "add") {
    // Resolved here: the daemon runs in another folder.
    const dirs = workspaces.map((w) =>
      w.includes(path.sep) || fs.existsSync(w) ? path.resolve(w) : path.join(workspacesRoot(), w),
    );
    const { starts, live } = await addStarts(dirs, claudeLauncher(), args.cap as number | null);
    for (const name of live) console.log(`Left out ${name}: it already has a live session`);
    console.log(`${waiting(starts)} waiting to start. See them: werkmeister budget status`);
    if (starts.paused) console.log("The list is paused: werkmeister budget starts resume");
    if (waiting(starts)) await needDaemon();
  } else if (action === "remove") {
    const name = path.basename(path.resolve(workspaces[0]));
    await removeStart(name);
    console.log(`Removed ${name} from the list. A session that is open stays open.`);
  } else if (action === "clear") {
    const { entries } = await clearStarts();
    console.log("Cleared the list. Sessions that are open stay open.");
    for (const e of entries)
      console.log(`Kept ${path.basename(e.workspace)}: it is starting right now`);
  } else {
    const starts = await pauseStarts(action === "pause");
    console.log(action === "pause" ? "Paused: no more sessions start." : "Resumed.");
    if (action === "resume" && waiting(starts)) await needDaemon();
  }
}
