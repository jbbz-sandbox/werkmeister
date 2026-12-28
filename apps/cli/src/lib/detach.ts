/**
 * `pr gate --detach` and `pr open --detach` (SW-1563). Claude Code stops a background job by signalling every
 * descendant of it, a `detached: true` child in its own process group included, and does so on its own when the
 * machine runs low on memory. So the run is started by a shell that exits at once, which leaves it no parent in
 * the session, and this command only follows its log and returns its exit code. The same command given again
 * while the run goes on follows that run.
 */

import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { dotDir, logsDir } from "werkmeister-core/dot_dir";
import { error, info } from "./config.js";

/** Set for the detached run only: it says to record an exit code, never where. */
const DETACHED = "WERKMEISTER_DETACHED";
const POLL_MS = 500;

interface Run {
  pid: number;
  /** When *pid* started; with it, a pid that another program took after a kill is not this run. */
  start: string;
  exit: number | null;
}

/** One run at a time per command line, so `pr gate --tests` and `pr open` don't follow each other. */
function filesOf(ws: string, args: string[]): { state: string; log: string } {
  const name = `detached-${args.join(" ").replace(/\W+/g, "-")}`;
  // `*.tmp` is already ignored on the record branch, and no `feature up` deletes it as it does `.gate/`.
  // The log is committed like the others.
  return {
    state: path.join(dotDir(ws), `${name}.tmp`),
    log: path.join(logsDir(ws), `${name}.log`),
  };
}

function readRun(file: string): Run | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Run;
  } catch {
    return null; // none yet, or caught mid-write: the next poll reads it
  }
}

/** When process *pid* started, or "" when there is none. */
function startOf(pid: number): string {
  try {
    const env = { ...process.env, LC_ALL: "C", TZ: "UTC" }; // the same text from every shell
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const writeRun = (file: string, run: Run) => fs.writeFileSync(file, JSON.stringify(run));

/**
 * In the detached run itself: record its exit code when it ends, and itself now, in case its follower was
 * stopped before it could. Does nothing in any other run, and returns false there.
 */
export function recordDetached(ws: string, args: string[]): boolean {
  if (!process.env[DETACHED]) return false;
  // Not for what this run starts: a nested `werkmeister pr` is no detached run.
  delete process.env[DETACHED];
  const { state } = filesOf(ws, args);
  const run = { pid: process.pid, start: startOf(process.pid) };
  writeRun(state, { ...run, exit: null });
  process.on("exit", (exit) => writeRun(state, { ...run, exit }));
  return true;
}

/** Start *args* as a CLI run with no parent in this session, its output in *log*; returns its pid. */
async function launch(args: string[], log: string): Promise<number> {
  const cli = [process.execPath, ...process.execArgv, process.argv[1] as string, ...args];
  const sh = spawn("sh", ["-c", '"$@" >"$0" 2>&1 </dev/null & echo $!', log, ...cli], {
    detached: true,
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, [DETACHED]: "1" },
  });
  let out = "";
  sh.stdout.on("data", (d) => {
    out += d;
  });
  await new Promise((resolve, reject) => {
    sh.on("error", reject);
    sh.on("close", resolve);
  });
  return Number(out);
}

/** Follow the detached run of *argv* (started here unless one is going), then return its exit code. */
export async function followDetached(ws: string, argv: string[]): Promise<number> {
  const args = argv.filter((a) => a !== "--detach");
  const { state, log } = filesOf(ws, args);
  const going = readRun(state);
  let pid: number;
  if (going?.exit === null && going.start && going.start === startOf(going.pid)) {
    pid = going.pid;
    info(`Following the run already going (pid ${pid}); no second one started.`);
  } else {
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.rmSync(state, { force: true }); // an old run's exit code, should the new one get its pid
    // shortcut: the same command given twice within these few ms starts two runs; take a lock if that shows.
    pid = await launch(args, log);
    const start = startOf(pid);
    // Not over the exit code of a run that has already ended.
    if (readRun(state)?.pid !== pid) writeRun(state, { pid, start, exit: null });
    info(`Started detached, pid ${pid}.`);
  }
  info(
    `If this command is stopped, the run goes on: give the same command again to follow it. Log: ${log}. To stop the run: kill ${pid}`,
  );
  const fd = fs.openSync(log, "r");
  const copy = () => {
    const buf = Buffer.alloc(64 * 1024);
    for (let n = fs.readSync(fd, buf); n > 0; n = fs.readSync(fd, buf))
      process.stdout.write(Buffer.from(buf.subarray(0, n)));
  };
  try {
    for (;;) {
      // Liveness before the exit code: a run that ends between the two has written it.
      const gone = !alive(pid);
      const run = readRun(state);
      copy();
      if (run?.pid === pid && run.exit !== null) {
        copy();
        return run.exit;
      }
      if (gone) {
        error(
          `The detached run (pid ${pid}) ended with no exit code, so it was killed. Log: ${log}`,
        );
        return 1;
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  } finally {
    fs.closeSync(fd);
  }
}
