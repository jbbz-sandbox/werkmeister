/** A workspace's current run: its stages' times and its event log lines, read through its record's git history. */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { sandboxHome } from "./config.js";
import { dotDir } from "./dot_dir.js";
import { recordEvent, runTag } from "./metrics.js";
import { recordGit } from "./record_git.js";
import { warn } from "./reporter.js";

const runGit = (dir: string, args: string[], pin?: Record<string, string>) =>
  spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, ...pin } });

/** Git in *ws*'s record, or null when its `.git` is not its own: this runs on the host, after an agent's tool call too (SW-1754). */
function recordRunner(ws: string): ((...args: string[]) => ReturnType<typeof runGit>) | null {
  const record = recordGit(ws);
  return !record || "why" in record ? null : (...args) => runGit(ws, args, record.pin);
}

/**
 * The commit on *rev* that first added a file other than `.gitkeep` under `stages/<stage>/output/`, or null.
 * *rev* is for a source clone; without it, *ws* is a workspace and its HEAD is read.
 */
export function firstFill(
  ws: string,
  stage: string,
  rev?: string,
): { commit: string; at: string } | null {
  const out = `stages/${stage}/output`;
  const git = rev ? (...args: string[]) => runGit(ws, args) : recordRunner(ws);
  const r = git?.(
    "log",
    ...(rev ? [rev] : []),
    "--diff-filter=A",
    "--format=%H %cI",
    "--",
    out,
    `:!${out}/.gitkeep`,
  );
  const line = r?.status === 0 ? r.stdout.trim().split("\n").pop() : ""; // newest first
  if (!line) return null;
  const [commit = "", at = ""] = line.split(" ");
  return { commit, at: new Date(at).toISOString() };
}

/** `<ws>/.werkmeister/stage-done/`: one empty file per stage whose `stage.done` is written. */
export const stageDoneDir = (ws: string) => path.join(dotDir(ws), "stage-done");

/**
 * Writes `stage.done` for each stage whose output/ was first filled by a commit and has none yet
 * (SW-777). Run from the agent-state hook after every tool call and at close-out, since the agent
 * makes the commit itself; `at` is the commit's time, so a late sweep is still exact.
 */
export function recordStageDone(ws: string): void {
  try {
    const root = path.join(ws, "stages");
    if (!fs.existsSync(root)) return;
    let done: Map<string, string> | undefined;
    for (const stage of fs
      .readdirSync(root)
      .filter((d) => /^\d+_/.test(d))
      .sort()) {
      const claim = path.join(stageDoneDir(ws), stage);
      if (fs.existsSync(claim)) continue;
      let filled = false;
      try {
        filled = fs.readdirSync(path.join(root, stage, "output")).some((f) => f !== ".gitkeep");
      } catch {}
      // Only a filled output/ spawns git, so a run whose stages are all claimed costs readdirs only.
      const fill = filled ? firstFill(ws, stage) : null;
      if (!fill) continue;
      fs.mkdirSync(stageDoneDir(ws), { recursive: true });
      try {
        // "wx" fails when the file exists: of parallel tool calls' hooks, one claims the stage.
        fs.closeSync(fs.openSync(claim, "wx"));
      } catch {
        continue;
      }
      // `metrics rebuild` logs stage.done without a claim (SW-1025): don't add a second line.
      // Checked only here, for a filled, unclaimed stage, so it stays off the hot path.
      done ??= stageDoneTimes(ws);
      // shortcut: keyed on stage, not commit, as stageDoneTimes is; a refilled stage is not re-logged.
      if (done.has(stage)) continue;
      recordEvent(
        {
          event: "stage.done",
          workspace: path.basename(ws),
          stage,
          commit: fill.commit,
          ...runTag(ws),
        },
        fill.at,
      );
    }
  } catch (err) {
    warn(`metrics: could not record stage.done: ${(err as Error).message}`);
  }
}

/** Author time (ms) of the oldest commit on *ws*'s record branch that its base lacks; null with no base, no own commit or a `.git` not its own. */
export function runStart(ws: string, git = recordRunner(ws)): number | null {
  // Local refs only: this runs from the agent-state hook, which must not reach the network (baseRef can).
  const base = ["origin/HEAD", "origin/main", "origin/master"].find(
    (ref) => git?.("rev-parse", "--verify", "--quiet", ref).status === 0,
  );
  if (!git || !base) return null;
  // Author time: a rebase or amend resets the committer time to now, and would drop the run's earlier lines.
  const r = git("log", "--format=%aI", `${base}..HEAD`);
  const first = r.status === 0 ? r.stdout.trim().split("\n").pop() : ""; // newest first
  return first ? Date.parse(first) : null;
}

/**
 * The log lines of *ws*'s current run, oldest month first. A line with a `run_id` is this run's
 * only when it is *ws*'s run id (SW-1140): a teammate's run or a reused name's earlier one has its own.
 * A line without one (written before SW-1140) is matched by workspace name: one older than the
 * record branch's first commit is left out (SW-1116), and a `stage.done` counts only when its commit
 * is in *ws*'s history. With no first commit to go by (no origin, no commit of its own, or a `.git` that
 * isn't its own), every other untagged line of the name counts.
 */
function* runLines(ws: string): Generator<{ line: string; e: Record<string, unknown> }> {
  const workspace = path.basename(ws);
  const { run_id } = runTag(ws);
  const git = recordRunner(ws);
  const start = runStart(ws, git);
  const untaggedIsMine = (e: Record<string, unknown>) => {
    if (start !== null && !(Date.parse(String(e["at"])) >= start)) return false;
    if (e["event"] !== "stage.done") return true;
    return git?.("merge-base", "--is-ancestor", String(e["commit"]), "HEAD").status === 0;
  };
  const dir = path.join(sandboxHome(), "metrics");
  let files: string[] = [];
  try {
    files = fs
      .readdirSync(dir)
      .filter((f) => /^events-.*\.jsonl$/.test(f))
      .sort();
  } catch {
    return;
  }
  for (const f of files) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(dir, f), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      if (e?.["workspace"] !== workspace) continue;
      const mine = e["run_id"] === undefined ? untaggedIsMine(e) : e["run_id"] === run_id;
      if (mine) yield { line, e };
    }
  }
}

/** *ws*'s `stage.done` times by stage, for its current run. */
export function stageDoneTimes(ws: string): Map<string, string> {
  const times = new Map<string, string>();
  for (const { e } of runLines(ws))
    if (e["event"] === "stage.done") times.set(String(e["stage"]), String(e["at"]));
  return times;
}

/**
 * *ws*'s run as raw log lines, for close-out to push as `metrics.jsonl` on the record branch
 * (SW-1104). Verbatim, so its owner's `metrics rebuild` drops them as already logged.
 */
export function workspaceSlice(ws: string): string[] {
  return [...runLines(ws)].map((r) => r.line);
}
