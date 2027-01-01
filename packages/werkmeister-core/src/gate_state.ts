/**
 * What the gate keeps in the workspace between runs: run and rerun counts, the containers it
 * stopped, and the recorded passes and rows that a later run can reuse.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { readLastStop, writeLastStop } from "./agent_state.js";
import { dotDir } from "./config.js";
import { logsDir } from "./dot_dir.js";
import type { GateCheck } from "./gate_files.js";
import { lastExecMarker } from "./lifecycle.js";
import { SHA } from "./pr_common.js";
import type { Deps } from "./pr_deps.js";
import { versionOnly } from "./version_bump.js";

/** Well inside the shortest sane idle_stop_minutes, so a running gate always reads as busy. */
export const EXEC_BEAT_MS = 60_000;
/** A test row's default limit: execRun's own host limit, so no row that passed before can fail on it (SW-1338). */
export const DEFAULT_TEST_TIMEOUT_S = 1800;

/**
 * SW-1603: record that a gate which *began* then stops the *containers* it started, for a second gate in this
 * workspace. A whole-feature stop recorded during the gate stays: it took them down first, and its session may
 * still hear of it.
 */
export function recordGateStop(ws: string, containers: string[], began: number): void {
  const last = readLastStop(ws);
  if (last && !last.containers && Date.parse(last.at) >= began) return;
  const why = "a `pr gate` or `pr open` that ended, and stops what it started";
  try {
    const at = new Date().toISOString();
    writeLastStop(ws, { at, why, killed: [], asked: true, containers });
  } catch {
    // a missing dot-dir must not fail the gate
  }
}

/** Record that the gate is about to `docker exec`, so the idle reaper keeps the containers. */
export function touchExecMarker(ws: string): void {
  try {
    fs.writeFileSync(lastExecMarker(ws), "");
  } catch {
    // a missing dot-dir must not fail the gate
  }
}

/**
 * This PR file's gate runs in this workspace so far, then one more: `gate.start`'s `retry` (SW-778).
 * Counted per PR file, since `pr gate` gates each in turn and the second repo's first run is no rerun (SW-1001).
 * Kept in the workspace, not counted from the metrics log, so a re-created workspace of the same name starts at 0.
 */
// shortcut: read-then-write, two gates starting together in one workspace get the same retry; lock it if that shows in the data.
export function nextGateRun(ws: string, stem: string): number {
  const file = path.join(dotDir(ws), `gate-runs-${stem}`);
  let n = 0;
  try {
    n = Number.parseInt(fs.readFileSync(file, "utf8"), 10) || 0;
  } catch {
    // no runs yet
  }
  try {
    fs.writeFileSync(file, `${n + 1}\n`);
  } catch {
    // a lost count must not fail the gate
  }
  return n;
}

/**
 * SW-1389: the Mac-load reruns this PR file's gate has asked for since its last pass. Kept in the
 * workspace as `nextGateRun`'s count is; `"count"` adds one, `null` clears it. Returns the count before.
 */
export function macLoadReruns(ws: string, stem: string, op?: "count" | null): number {
  const file = path.join(dotDir(ws), `mac-load-reruns-${stem}`);
  let n = 0;
  try {
    n = Number.parseInt(fs.readFileSync(file, "utf8"), 10) || 0;
    if (op === null) fs.rmSync(file, { force: true });
  } catch {
    // none yet
  }
  try {
    if (op === "count") fs.writeFileSync(file, `${n + 1}\n`);
  } catch {
    // a lost count must not fail the gate
  }
  return n;
}

/** SW-1197: a passing tested gate on one worktree, which `pr open` reuses on the same files, base and commands. */
interface GatePass {
  /** SW-1610: the git tree of the files it tested, committed or not, so committing them keeps the pass. */
  tree: string;
  base: string;
  base_sha: string;
  commands: string[];
  commands_sha256: string;
  at: string;
  by: "pr gate --tests" | "pr gate" | "pr open";
}
type GateKey = Omit<GatePass, "at" | "by">;
/** What gateChecks hands back to runGate: the key once it reached the rows, whether it reused a pass, and the rows it kept (SW-1626). */
export type PassState = {
  key?: GateKey;
  reused?: boolean;
  kept?: Record<string, string>;
  /** When the run that wrote the oldest of these rows' coverage reports began (SW-1744). */
  since?: string;
};

export const gatePassPath = (ws: string, dir: string) =>
  path.join(logsDir(ws), `gate-pass-${dir}.json`);
export const commandsSha = (commands: string[]) =>
  createHash("sha256").update(commands.join("\n")).digest("hex");

export function readGatePass(ws: string, dir: string): GatePass | null {
  try {
    const p = JSON.parse(fs.readFileSync(gatePassPath(ws, dir), "utf8")) as GatePass;
    // A record from before SW-1610 has no `tree`.
    return typeof p.tree === "string" && typeof p.commands_sha256 === "string" ? p : null;
  } catch {
    return null;
  }
}

/** Writes or drops the record; a failure only costs the next `pr open` a rerun. */
export function saveGatePass(ws: string, dir: string, pass: GatePass | null): void {
  try {
    if (!pass) fs.rmSync(gatePassPath(ws, dir), { force: true });
    else {
      fs.mkdirSync(logsDir(ws), { recursive: true });
      fs.writeFileSync(gatePassPath(ws, dir), `${JSON.stringify(pass, null, 2)}\n`);
    }
  } catch {
    /* best effort */
  }
}

/** SW-1626: the rows that passed in a gate that ended `retry later`, each with when, for the next run on the same key. */
type GateRows = GateKey & { rows: Record<string, string>; since?: string };

const gateRowsPath = (ws: string, dir: string) => path.join(logsDir(ws), `gate-rows-${dir}.json`);

export function readGateRows(ws: string, dir: string): GateRows | null {
  try {
    const r = JSON.parse(fs.readFileSync(gateRowsPath(ws, dir), "utf8")) as GateRows;
    const rows = Object.values(r.rows);
    // A record from before SW-1744 has no `since`.
    const dated = [r.since, ...rows].every((at) => typeof at === "string");
    return typeof r.tree === "string" && dated ? r : null;
  } catch {
    return null;
  }
}

/** Keeps the passed rows of a gate that ended `retry later`, else drops the record; a failure only costs a rerun. */
export function saveGateRows(
  ws: string,
  dir: string,
  pass: PassState,
  retried: GateCheck[] | null,
): void {
  try {
    if (!pass.key || !retried) {
      fs.rmSync(gateRowsPath(ws, dir), { force: true });
      return;
    }
    const at = new Date().toISOString();
    const rows = { ...pass.kept };
    for (const c of retried)
      if (c.ok && /^(lint|test .+)$/.test(c.name) && !c.detail.startsWith("skipped: "))
        rows[c.name] = at;
    fs.mkdirSync(logsDir(ws), { recursive: true });
    const record: GateRows = { ...pass.key, rows, since: pass.since };
    fs.writeFileSync(gateRowsPath(ws, dir), `${JSON.stringify(record, null, 2)}\n`);
  } catch {
    /* best effort */
  }
}

/**
 * SW-1545: *was* as if recorded on today's base, when only version bumps (a release) moved that base and the
 * files differ from the tested ones by exactly those bumps, which rebasing onto them brings in. Anything
 * else, a git failure too, returns *was* as it is, and the gate reruns.
 */
export async function pastVersionBumps<T extends GateKey>(
  was: T | null,
  now: GateKey,
  dir: string,
  deps: Deps,
  note: (detail: string) => void,
): Promise<T | null> {
  if (!was || was.base !== now.base || was.base_sha === now.base_sha) return was;
  // The record is a file an agent can write: git would read a value that isn't a sha as an option.
  if (!SHA.test(was.base_sha) || !SHA.test(was.tree)) return was;
  const git = async (...args: string[]) => {
    const r = await deps.run("git", ["-C", dir, ...args]);
    return r.code ? "" : r.stdout;
  };
  const bases = [was.base_sha, now.base_sha];
  if (!versionOnly(await git("diff", "--no-ext-diff", "--no-renames", ...bases))) return was;
  if (was.tree !== now.tree) {
    // Raw lines: each changed path with its blob before and after.
    const bumps = await git("diff-tree", "-r", ...bases);
    if (!bumps || bumps !== (await git("diff-tree", "-r", was.tree, now.tree))) return was;
  }
  note(`origin/${now.base} moved only by version bumps since the recorded pass`);
  return { ...was, base_sha: now.base_sha, tree: now.tree };
}
