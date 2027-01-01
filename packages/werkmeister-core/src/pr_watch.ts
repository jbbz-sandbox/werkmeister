/**
 * The PR watch passes: claim the messages that PR changes owe to sessions, deliver them,
 * and keep the stamps that pushed GitHub events leave for the desktop sessions.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { clearNotice, raiseNotice, writeWakeNudge } from "./agent_state.js";
import { sandboxHome } from "./config.js";
import { liveSessions } from "./lifecycle.js";
import { LOCK_BUSY, type PrCallback, type PrView, takeLock } from "./pr_common.js";
import { type Deps, defaultDeps } from "./pr_deps.js";
import {
  parsePrFile,
  readPrFiles,
  reason,
  reviewAsks,
  SETTLED,
  statusOf,
  writePrFields,
} from "./pr_state.js";
import { refreshPrStatus } from "./pr_status.js";
import { callbackMessage, wakeEvents, wakeMessage } from "./pr_wake.js";
import {
  listWorkspaces,
  resolveSessionSource,
  sendToClaudeSession,
  sessionStartDir,
  WorkspaceError,
} from "./sandbox.js";

// `pr open` writes `session` (and `host_session` inside the desktop app) into the PR file;
// a watch pass tells that session once per status change, tracked by `notified` (#236).

/**
 * Refresh every workspace's callback PRs and claim the messages their status changes owe.
 * The claim (`notified`, or dropping the callback once settled) is written before delivery,
 * so a failed delivery is lost rather than sent twice. Without `desktop`, callbacks with a
 * `host_session` are left for the mod, which alone can reach the desktop app.
 */
export async function claimCallbacks(
  workspaces: string[],
  opts: { desktop: boolean },
  deps: Deps = defaultDeps(),
  lockFile = path.join(sandboxHome(), "pr-callbacks.lock"),
): Promise<{ claimed: PrCallback[]; lines: string[] }> {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  if (!takeLock(lockFile)) return { claimed: [], lines: [LOCK_BUSY] };
  const claimed: PrCallback[] = [];
  const lines: string[] = [];
  try {
    for (const ws of workspaces) {
      const callbacks = () => {
        try {
          return readPrFiles(ws).filter(
            (f) => f.fm["session"] && (opts.desktop || !f.fm["host_session"]),
          );
        } catch {
          return []; // a malformed PR file: the gate and `pr status` report it
        }
      };
      const before = callbacks();
      if (!before.length) continue;
      let views = new Map<string, PrView>();
      if (before.some((f) => statusOf(f) === "open" || statusOf(f) === "merged")) {
        const refreshed = await refreshPrStatus(ws, deps);
        views = refreshed.views;
        for (const l of refreshed.lines) lines.push(`${path.basename(ws)}/${l}`);
      }
      const changed: string[] = [];
      for (const f of callbacks()) {
        const status = statusOf(f);
        const url = String(f.fm["url"] ?? "");
        const session = String(f.fm["session"]);
        const sessionDir = reason(f.fm["session_cwd"]) || null;
        const hostSession = reason(f.fm["host_session"]) || null;
        // A headless turn would fork a session in use: hand the message to its hooks instead (SW-418).
        const held = async () => {
          if (hostSession || !(await deps.sessionBusy(ws, session, sessionDir))) return false;
          lines.push(`${f.dir}: wake held, session ${session} in use`);
          // Only an open session fires hooks; one closed in the last minutes stays unclaimed for a headless pass.
          if (!liveSessions(ws).some((s) => s.sessionId === session)) return "wait";
          writeWakeNudge(ws, session, message as string);
          return true;
        };
        let nudged = false;
        let message: string | null;
        let fields: Record<string, string | undefined>;
        if (status !== (reason(f.fm["notified"]) || "open")) {
          message = callbackMessage(status, url, reason(f.fm["release"]) || undefined);
          const h = message ? await held() : false;
          if (h === "wait") continue;
          nudged = h;
          fields = SETTLED.has(status)
            ? {
                session: undefined,
                session_cwd: undefined,
                host_session: undefined,
                notified: undefined,
                notified_checks: undefined,
                notified_queue: undefined,
                notified_review: undefined,
                notified_conflict: undefined,
                notified_no_ci: undefined,
                fixing: undefined,
                conflict_head: undefined,
                // A settled PR's open questions can no longer be acted on (SW-1458).
                review_asks: undefined,
              }
            : { notified: status };
        } else {
          const view = views.get(f.path);
          if (status !== "open" || !view) continue;
          const wake = await wakeEvents(ws, f, view, deps);
          lines.push(...wake.lines.map((l) => `${path.basename(ws)}/${l}`));
          message = wake.events.length ? wakeMessage(url, wake.events) : null;
          const h = message ? await held() : false;
          if (h === "wait") continue;
          nudged = h;
          fields = wake.claim;
          if (wake.resolvedAsks.length) {
            // Re-read: a `pr thread --ask` during this pass's GitHub reads must not be written over.
            const now = reviewAsks(parsePrFile(f.path)).filter(
              (a) => !wake.resolvedAsks.includes(a.id),
            );
            fields.review_asks =
              now.map((a) => `${a.id} ${a.url} ${a.text}`).join("\n") || undefined;
          }
          if (!Object.keys(fields).length) continue;
        }
        if (message && !nudged)
          claimed.push({ ws, dir: f.dir, url, session, sessionDir, hostSession, message });
        writePrFields(f, fields);
        changed.push(path.relative(ws, f.path));
      }
      if (changed.length)
        lines.push((await deps.commitRecord(ws, "chore: record PR callback", changed)).message);
    }
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
  return { claimed, lines };
}

/**
 * Check-in's freshness pass (SW-65): ship merged PR files by `pr status`'s release-tag rule,
 * without `gh`. Skipped while a callback pass holds the lock — it is refreshing them already.
 */
export async function shipMerged(
  workspaces: string[],
  deps?: Deps,
  lockFile = path.join(sandboxHome(), "pr-callbacks.lock"),
): Promise<string[]> {
  const due = workspaces.filter((ws) => {
    try {
      return readPrFiles(ws).some((f) => statusOf(f) === "merged");
    } catch {
      return false; // a malformed PR file: the gate and `pr status` report it
    }
  });
  if (!due.length) return [];
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  if (!takeLock(lockFile)) return [LOCK_BUSY];
  const lines: string[] = [];
  try {
    const d = deps ?? defaultDeps();
    for (const ws of due)
      for (const l of (await refreshPrStatus(ws, d, { gh: false })).lines)
        lines.push(`${path.basename(ws)}/${l}`);
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
  return lines;
}

/**
 * Resume a terminal session headlessly with its message, and wait for the turn. Nobody is there to
 * approve, so it gets the workspace's autonomous rules (SW-313); returns the calls it was refused.
 */
export async function deliverHeadless(cb: PrCallback): Promise<string[]> {
  const name = path.basename(cb.ws);
  const dir = cb.sessionDir ?? (await sessionStartDir(cb.ws, cb.session)) ?? cb.ws;
  // sendToClaudeSession falls back to the newest session for an unknown id; a callback reaches its own or none.
  if ((await resolveSessionSource(name, cb.session, dir)).sessionId !== cb.session)
    throw new WorkspaceError(`session ${cb.session} is gone`);
  const { result } = await sendToClaudeSession(name, cb.message, cb.session, dir, {
    unattended: cb.ws,
    wait: true,
  });
  return result?.denied ?? [];
}

/**
 * Uncommitted edits or commits on no remote in *dir*. A refused call the agent retried in an allowed
 * form (Claude Code's own `cd … && git` and shell-operator checks outrank allow rules) leaves neither.
 */
async function fixLeftBehind(dir: string, deps: Deps): Promise<boolean> {
  const status = await deps.run("git", ["-C", dir, "status", "--porcelain"]);
  const unpushed = await deps.run("git", ["-C", dir, "rev-list", "HEAD", "--not", "--remotes"]);
  return (
    status.code !== 0 || !!status.stdout.trim() || unpushed.code !== 0 || !!unpushed.stdout.trim()
  );
}

/**
 * Makes one pass over every workspace's open pull requests, the same pass
 * `werkmeister pr watch` makes, and wakes the Claude sessions that opened them
 * when a PR needs work (a failing check, a conflict, a review). Runs in-process
 * and calls `gh`. It has side effects: it resumes those sessions headless with a
 * message, and, unless `repo` is given, stops the containers of workspaces that
 * have sat idle. It never merges a PR and never closes out a workspace.
 *
 * @param opts - `desktop: true` returns the messages meant for sessions open in
 * the Claude desktop app instead of leaving them; `repo` (`owner/name`) limits
 * the pass to workspaces with a PR in that repo.
 * @param deps - The services it uses; leave it at its default.
 * @param send - How a message reaches a session; leave it at its default.
 * @param idleLock - The lock file that keeps two idle-stop passes apart; leave it at its default.
 * @returns `ok` (always true), `lines` (what the pass did, one line per event),
 * and `desktop` (with `desktop: true`, each message to send: its `ws`, `session`, `url` and `message`).
 * @throws Error when `repo` is given and another pass is already running.
 *
 * @example
 * ```ts
 * import { watchPrs } from "werkmeister-core/sdk";
 *
 * const { lines } = await watchPrs({ desktop: false });
 * for (const line of lines) console.log(line);
 * ```
 */
export async function watchPrs(
  opts: { desktop: boolean; repo?: string },
  deps: Deps = defaultDeps(),
  send: (cb: PrCallback) => Promise<string[] | void> = deliverHeadless,
  idleLock = path.join(sandboxHome(), "idle-stop.lock"),
): Promise<{
  /** Always true: a failing workspace is reported in `lines`, not here. */
  ok: boolean;
  /** What the pass did, one line per event. */
  lines: string[];
  /** With `desktop: true`, the messages for the caller to send to Desktop sessions. */
  desktop: PrCallback[];
}> {
  const { workspaces } = await listWorkspaces();
  let paths = workspaces.map((w) => w.path);
  // A pushed GitHub event (SW-583) names its repo; GitHub's full_name case can differ from the PR file's.
  const repo = opts.repo?.toLowerCase();
  if (repo) {
    const hasRepo = (ws: string) => {
      // One workspace's broken PR file must not stop every repo's events (claimCallbacks skips it too).
      try {
        return readPrFiles(ws).some((f) => String(f.fm.repo ?? "").toLowerCase() === repo);
      } catch {
        return false;
      }
    };
    paths = paths.filter(hasRepo);
    if (!paths.length)
      return {
        ok: true,
        lines: [`github ingest: no workspace has a PR for ${opts.repo}; ignored`],
        desktop: [],
      };
  }
  const { claimed, lines } = await claimCallbacks(paths, opts, deps);
  // A pushed event acted on by no pass would wait for the next scheduled one: throw, so SQS redelivers it.
  if (repo && lines[0] === LOCK_BUSY)
    throw new Error(`${LOCK_BUSY}; ${opts.repo} left for redelivery`);
  const desktop: PrCallback[] = [];
  for (const cb of claimed) {
    if (cb.hostSession) {
      desktop.push(cb);
      continue;
    }
    try {
      const denied = (await send(cb)) ?? [];
      lines.push(`${cb.dir}: resumed session ${cb.session}: ${cb.message}`);
      if (denied.length && (await fixLeftBehind(path.join(cb.ws, cb.dir), deps))) {
        const blocked = `auto-fix blocked: needs approval — ${denied.join("; ")}`;
        lines.push(`${cb.dir}: ${blocked}`);
        raiseNotice(cb.ws, `autofix-${cb.dir}`, {
          what: blocked,
          action: "Approve the refused calls, or run them yourself",
          url: cb.url,
        });
      } else {
        clearNotice(cb.ws, `autofix-${cb.dir}`);
        if (denied.length)
          lines.push(
            `${cb.dir}: auto-fix: ${denied.length} calls refused and retried — ${denied.join("; ")}`,
          );
      }
    } catch (e) {
      lines.push(`${cb.dir}: could not resume session ${cb.session}: ${(e as Error).message}`);
    }
  }
  // A pushed pass is for one repo; reaping every workspace stays with the scheduled pass.
  if (repo) {
    if (!opts.desktop && paths.some((ws) => hasDesktopCallback(ws, repo))) {
      // SW-272: only the mod inside the desktop app reaches these sessions; leave it a stamp.
      try {
        if (writePushStamp(opts.repo as string))
          lines.push(`github ingest: desktop pass owed for ${opts.repo}`);
      } catch (e) {
        // The terminal side is done: a throw here would make SQS redeliver an event already handled.
        lines.push(`github ingest: could not leave a desktop stamp: ${(e as Error).message}`);
      }
    }
    return { ok: true, lines, desktop };
  }
  // Its own lock: every desktop session's timer runs this pass, and two reapers would race compose.
  fs.mkdirSync(path.dirname(idleLock), { recursive: true });
  if (takeLock(idleLock)) {
    try {
      lines.push(...(await deps.reapIdle()).lines);
    } finally {
      fs.rmSync(idleLock, { force: true });
    }
  } else lines.push("another idle-stop pass is running");
  return { ok: true, lines, desktop };
}

// GitHub's owner/name charset; owners have no `_`, so `__` splits a stamp name unambiguously.
const GITHUB_REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const CLAIMED = ".claimed-";
const PARTIAL = ".tmp-";
// A stamp claim left this long belongs to a mod child that was killed mid-pass.
const LEFTOVER_MS = 10 * 60_000;

/**
 * The folder where a pushed GitHub event leaves one stamp per repo for the desktop
 * sessions: only the werkmeister mod inside the Claude desktop app can message them.
 * A file there with no `.claimed-` or `.tmp-` in its name means {@link watchPushedPrs}
 * has a pass to run.
 *
 * @returns The folder's path, under `~/.werkmeister`. It may not exist yet.
 *
 * @example
 * ```ts
 * import { readdirSync } from "node:fs";
 * import { prPushDir } from "werkmeister-core/sdk";
 *
 * const owed = readdirSync(prPushDir()).filter((n) => !/\.(claimed|tmp)-/.test(n));
 * console.log(owed);
 * ```
 */
export function prPushDir(): string {
  return path.join(sandboxHome(), "pr-push");
}

function hasDesktopCallback(ws: string, repo: string): boolean {
  try {
    return readPrFiles(ws).some(
      (f) =>
        String(f.fm.repo ?? "").toLowerCase() === repo && f.fm["session"] && f.fm["host_session"],
    );
  } catch {
    return false; // a malformed PR file: the gate and `pr status` report it
  }
}

/** Writes `repo`'s stamp; false, writing nothing, for a repo name GitHub could not have sent. */
function writePushStamp(repo: string): boolean {
  if (!GITHUB_REPO.test(repo)) return false;
  const dir = prPushDir();
  fs.mkdirSync(dir, { recursive: true });
  const stamp = path.join(dir, repo.toLowerCase().replace("/", "__"));
  // Renamed into place, so a session listing the folder never takes half a file.
  const partial = `${stamp}${PARTIAL}${process.pid}`;
  fs.writeFileSync(partial, repo);
  fs.renameSync(partial, stamp);
  return true;
}

/**
 * Runs the desktop pass for each repo a pushed GitHub event left a stamp for, the pass the
 * werkmeister mod otherwise runs every 10 minutes. Each stamp is claimed by renaming it, so
 * of several desktop sessions checking at once exactly one runs the pass for it.
 *
 * @param deps - The services it uses; leave it at its default.
 * @param send - How a message reaches a terminal session; leave it at its default.
 * @returns `ok` (always true), `lines` (what the passes did) and `desktop` (each message
 * for the caller to send to a desktop session), as {@link watchPrs} returns them.
 *
 * @example
 * ```ts
 * import { watchPushedPrs } from "werkmeister-core/sdk";
 *
 * const { desktop } = await watchPushedPrs();
 * for (const cb of desktop) console.log(cb.hostSession, cb.message);
 * ```
 */
export async function watchPushedPrs(
  deps: Deps = defaultDeps(),
  send: (cb: PrCallback) => Promise<string[] | void> = deliverHeadless,
): Promise<{
  /** Always true: a failing pass is reported in `lines`, not here. */
  ok: boolean;
  /** What the passes did, one line per event. */
  lines: string[];
  /** The messages for the caller to send to desktop sessions. */
  desktop: PrCallback[];
}> {
  const lines: string[] = [];
  const desktop: PrCallback[] = [];
  const dir = prPushDir();
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return { ok: true, lines, desktop }; // no event pushed yet
  }
  for (const name of names) {
    const file = path.join(dir, name);
    if (name.includes(CLAIMED) || name.includes(PARTIAL)) {
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > LEFTOVER_MS) fs.rmSync(file, { force: true });
      } catch {
        /* taken meanwhile */
      }
      continue;
    }
    const claimed = `${file}${CLAIMED}${process.pid}`;
    try {
      fs.renameSync(file, claimed);
    } catch {
      continue; // another session took it
    }
    try {
      // A rename keeps the stamp's mtime: restart it, or a stamp older than LEFTOVER_MS is swept mid-pass.
      const now = new Date();
      fs.utimesSync(claimed, now, now);
      const repo = fs.readFileSync(claimed, "utf8").trim();
      // An empty repo would make this the scheduled pass, reaper and all.
      if (!GITHUB_REPO.test(repo)) {
        fs.rmSync(claimed, { force: true });
        continue;
      }
      const r = await watchPrs({ desktop: true, repo }, deps, send);
      lines.push(...r.lines);
      desktop.push(...r.desktop);
      fs.rmSync(claimed, { force: true });
    } catch (e) {
      lines.push((e as Error).message);
      // Put it back for the next check, unless a newer event already left a fresh stamp.
      try {
        if (fs.existsSync(file)) fs.rmSync(claimed, { force: true });
        else fs.renameSync(claimed, file);
      } catch {
        /* swept meanwhile: the next event leaves a new stamp, and the 10-minute pass covers it */
      }
    }
  }
  return { ok: true, lines, desktop };
}
