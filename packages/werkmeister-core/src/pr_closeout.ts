/**
 * Close-out of a workspace: the checks before it, the issue move, `closeout.md`,
 * the removal and the merged branches' deletion.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { sandboxHome } from "./config.js";
import { writeContextSnapshot } from "./context_snapshot.js";
import { writeCoverageSnapshot } from "./coverage.js";
import { eachIssue, moveIssue } from "./issue_status.js";
import { issueRefsOf } from "./issue_tracker.js";
import type { IssueTrackerStrategy } from "./issue_trackers/types.js";
import { timed, writeLogRecord } from "./metrics.js";
import { shippedComment, takeLock, withTracking } from "./pr_common.js";
import { type Deps, defaultDeps } from "./pr_deps.js";
import {
  abandonWorkspace,
  commitsAhead,
  lifecycleOf,
  originBase,
  ownBranch,
  ownWorktree,
  type Run,
  readPrFiles,
  renderCloseout,
  statusOf,
} from "./pr_state.js";
import { recordGit } from "./record_git.js";
import { workspaceSlice } from "./run_history.js";
import { listRepoWorktrees, resolveWorkspaceDir, WorkspaceError } from "./sandbox.js";
import { standardsEditBlocker } from "./standards_pr.js";
import { releaseVscodeSessions } from "./terminal_sessions.js";
import { writeUsageSnapshot } from "./usage_snapshot.js";
import { repoDir } from "./workspace_layout.js";
import { loadConfigFile } from "./workspace_prompts.js";

/** Why a no-PR close-out can't call *ws* untouched: per code worktree, uncommitted changes or commits not on its base. */
async function untouchedBlockers(ws: string, run: Run): Promise<string[]> {
  const out: string[] = [];
  for (const { repo, dir } of await listRepoWorktrees(ws)) {
    const own = ownWorktree(ws, repo, run);
    if ("why" in own) {
      out.push(`${repo}: can't tell what it changed (${own.why})`);
      continue;
    }
    // Not own.run, which leaves out edits inside a submodule: the removal would delete them.
    const status = await run("git", ["-C", dir, "status", "--porcelain"], undefined, own.pin);
    if (status.code !== 0) out.push(`${repo}: can't tell whether it has uncommitted changes`);
    else if (status.stdout.trim()) out.push(`${repo}: uncommitted changes`);
    const base = await originBase(dir, own.run);
    const n = await commitsAhead(dir, base, own.run);
    if (n === null) out.push(`${repo}: can't tell whether it has commits not on ${base}`);
    else if (n > 0) out.push(`${repo}: ${n} commit(s) not on ${base}`);
  }
  return out;
}

/** The abandon comment: the reason verbatim, and where the post-mortem survives the folder's removal (SW-795). */
function abandonComment(ws: string, why: string): string {
  const lines = [`Abandoned, not shipped: ${why}`];
  if (fs.existsSync(path.join(ws, "postmortem.md"))) {
    const record = recordGit(ws);
    // A record that passes the check has its own branch checked out.
    const where =
      record && "pin" in record ? `branch ${ownBranch(ws)}` : "the workspace's record branch";
    lines.push(`Post-mortem: postmortem.md on ${where}, pushed at removal.`);
  }
  return lines.join("\n");
}

/** `--keep-open`: back in the queue instead of Done (SW-795). */
// shortcut: To Do is Jira's default name; make it an issue_statuses point if a project names it otherwise.
// GitHub's `open` drops the issue's `status:` labels, so a no-board ready list shows it again (SW-1320).
async function reopenIssue(
  tracker: IssueTrackerStrategy,
  ref: string,
  comment: string,
): Promise<string> {
  const status = tracker.id === "jira" ? "To Do" : "open";
  try {
    await tracker.updateIssue(ref, { status, comment });
    return `${ref} → ${status}`;
  } catch (e) {
    return `${ref} not moved to "${status}": ${(e as Error).message}`;
  }
}

/**
 * Closes out a finished workspace and removes it. This is destructive: for a
 * shipped workspace it moves the issue to done, writes `closeout.md`, removes
 * the workspace (its containers, worktrees and folder) and deletes the merged
 * branches, locally and on `origin`. Runs in-process and calls `git` and the
 * issue tracker. Running it again after a removal that failed finishes the job.
 *
 * @param name - The workspace's folder name.
 * @param opts - `abandon`: give up on unshipped work with this reason; the issue
 * moves to its `abandoned` status (Jira: Done) with the reason and the post-mortem's
 * branch as a comment, and every branch is pushed and kept.
 * `keepOpen`: with `abandon`, put the issue back as To Do (GitHub: left open, its `status:` labels removed) instead.
 * `noPr`: the work changed no repo, so close it as done with this reason instead of a PR.
 * `skipPostmortem`: close without a `postmortem.md`, with this reason.
 * Each needs a non-empty reason; `noPr` can't be combined with the other two.
 * @param deps - The services it uses; leave it at its default.
 * @returns `command`, the matching CLI command; `output`, what it did, one step per line;
 * `path`, the workspace folder (now removed); and `terminals`, `claude` sessions
 * still running in that folder, for a person to exit.
 * @throws {@link WorkspaceError} when `name` is not a workspace, a reason is
 * empty, the options conflict, another close-out of it is running, the
 * workspace has no `postmortem.md` (without `skipPostmortem`), or a PR is not
 * yet shipped, closed or abandoned (without `abandon` or `noPr`).
 *
 * @example
 * ```ts
 * import { closeOut, WorkspaceError } from "werkmeister-core/sdk";
 *
 * try {
 *   const { output, terminals } = await closeOut("my-workspace");
 *   console.log(output, ...terminals);
 * } catch (e) {
 *   if (e instanceof WorkspaceError) console.error(e.message);
 *   else throw e;
 * }
 * ```
 */
export async function closeOut(
  name: string,
  opts: { abandon?: string; skipPostmortem?: string; noPr?: string; keepOpen?: boolean } = {},
  deps: Deps = defaultDeps(),
): ReturnType<typeof closeOutUntimed> {
  const ws = await resolveWorkspaceDir(name).catch(() => null);
  const run = () => closeOutUntimed(name, opts, deps);
  return ws
    ? timed(opts.abandon?.trim() ? "workspace.abandon" : "workspace.close", ws, run)
    : run();
}

async function closeOutUntimed(
  name: string,
  opts: { abandon?: string; skipPostmortem?: string; noPr?: string; keepOpen?: boolean },
  deps: Deps,
): Promise<{
  /** The equivalent CLI command, e.g. `werkmeister workspace close <name>`. */
  command: string;
  /** What close-out did, one step per line. */
  output: string;
  /** The workspace folder (removed on success). */
  path: string;
  /** Terminal `claude` sessions still running in the folder, for the person to `/exit`. */
  terminals: string[];
}> {
  const why = opts.abandon?.trim();
  if (opts.abandon !== undefined && !why) {
    throw new WorkspaceError(
      `Abandon needs a reason: werkmeister workspace abandon "<reason>" ${name}`,
    );
  }
  const skip = opts.skipPostmortem?.trim();
  if (opts.skipPostmortem !== undefined && !skip) {
    throw new WorkspaceError(
      `Skipping the post-mortem needs a reason: werkmeister workspace close ${name} --skip-postmortem "<reason>"`,
    );
  }
  if (opts.keepOpen && !why) {
    throw new WorkspaceError(
      `--keep-open puts an abandoned issue back in the queue, so it needs abandon: werkmeister workspace abandon "<reason>" ${name} --keep-open`,
    );
  }
  const noPr = opts.noPr?.trim();
  if (opts.noPr !== undefined && !noPr) {
    throw new WorkspaceError(
      `--no-pr needs a reason: werkmeister workspace close ${name} --no-pr "<reason>"`,
    );
  }
  if (noPr && (why || skip)) {
    throw new WorkspaceError(
      `--no-pr closes a finished workspace as done, so it can't be combined with ${why ? "abandon" : "--skip-postmortem"}.`,
    );
  }
  const ws = await resolveWorkspaceDir(name).catch((e: Error) => {
    // A finished close-out removed the folder, so a rerun lands here (SW-90).
    throw /^No such workspace/.test(e.message)
      ? new WorkspaceError(`${e.message} — already closed out, or never created.`)
      : e;
  });
  // Fail fast rather than wait: the pane, MCP server and VS Code call this in long-lived processes,
  // and the run holding the lock reports the outcome itself.
  const lock = path.join(sandboxHome(), `close-out-${path.basename(ws)}.lock`);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  if (!takeLock(lock)) {
    throw new WorkspaceError(
      `close-out of '${name}' is already running; that run reports the result. If none is, delete ${lock}.`,
    );
  }
  try {
    return await closeOutLocked(name, ws, why, skip, noPr, !!opts.keepOpen, deps);
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

async function closeOutLocked(
  name: string,
  ws: string,
  why: string | undefined,
  skip: string | undefined,
  noPr: string | undefined,
  keepOpen: boolean,
  deps: Deps,
): Promise<{ command: string; output: string; path: string; terminals: string[] }> {
  const command = `werkmeister workspace ${why ? "abandon <reason>" : "close"} ${name}`;
  const cfg = loadConfigFile(ws, null);
  // SW-1516: close-out skips removalBlockers, and the post-mortem just before it is what makes these edits.
  const edit = standardsEditBlocker(ws);
  if (edit) throw new WorkspaceError(`'${name}' is not closed out: ${edit}.`);
  // SW-108: a run's lessons go with the workspace unless someone asks for them on purpose.
  // A retry (closeout.md written, removal failed) already passed this.
  const postmortem = path.join(ws, "postmortem.md");
  const postmortemRefusal =
    !skip && !fs.existsSync(path.join(ws, "closeout.md")) && !fs.existsSync(postmortem)
      ? `'${name}' has no postmortem.md. Run the post-mortem first: ask Claude to close out (the werkmeister \`postmortem\` skill), ` +
        `or skip it with \`werkmeister workspace ${why ? 'abandon "<reason>"' : "close"} ${name} --skip-postmortem "<reason>"\`.`
      : null;
  // Before abandonWorkspace, which rewrites the PR files: a refusal changes nothing.
  if (why && postmortemRefusal) throw new WorkspaceError(postmortemRefusal);
  // A retry after a failed removal: the issue already moved and has the comment, so it is not posted twice.
  const retry = fs.existsSync(path.join(ws, "closeout.md"));
  // Abandoning rewrites the PR files, so it checks here; a plain close checks once it knows the work shipped.
  if (why) {
    await deps.checkRemovable(ws);
    abandonWorkspace(ws, why);
  }
  const life = lifecycleOf(ws);
  const spikeDone =
    life.prs.length === 0 &&
    String(cfg["work_type"] ?? "")
      .trim()
      .toLowerCase() === "spike";
  // A retry (closed-out) passed these checks on its first run.
  if (noPr && life.state !== "closed-out") {
    if (life.prs.length) {
      throw new WorkspaceError(
        `'${name}' has PR files (${life.prs.map((p) => p.stem).join(", ")}); --no-pr is only for a workspace whose work needed no PR.`,
      );
    }
    if (!fs.existsSync(postmortem)) {
      throw new WorkspaceError(
        `'${name}' has no postmortem.md. --no-pr closes a finished workspace: run the post-mortem first (the werkmeister \`postmortem\` skill).`,
      );
    }
    const touched = await untouchedBlockers(ws, deps.run);
    if (touched.length) {
      throw new WorkspaceError(
        `'${name}' changed a repo, so --no-pr can't close it: ${touched.join("; ")}. ` +
          `Commit and open a PR (\`werkmeister pr open\`), or give up with \`werkmeister workspace abandon "<reason>" ${name}\`.`,
      );
    }
  }
  // closed-out: closeout.md was written but removal failed; running again finishes it.
  if (
    !(
      life.state === "shipped" ||
      life.state === "abandoned" ||
      life.state === "closed-out" ||
      spikeDone ||
      noPr
    )
  ) {
    const detail = life.prs.map((p) => `${p.stem}: ${p.status}`).join(", ") || "no PR files";
    throw new WorkspaceError(
      `'${name}' is ${life.state} (${detail}). Close-out needs every PR shipped, closed or abandoned — run \`werkmeister pr status\` after the release, ` +
        `or give up with \`werkmeister workspace abandon "<reason>" ${name}\`.` +
        // Only skip_release reaches merged with nothing to release; a PR with a changeset must wait (#145, SW-393).
        (life.prs.some((p) => p.status === "merged" && p.skip_release)
          ? " A merged PR with skip_release that ships nothing never gets a tag: if so, set `release: none` in its PR file, then run `werkmeister pr status`."
          : "") +
        (life.prs.length
          ? ""
          : ` If the work changed no repo, close it as done: \`werkmeister workspace close ${name} --no-pr "<reason>"\`.`),
    );
  }
  // After the ship check, so an unshipped workspace hears that first.
  if (postmortemRefusal) throw new WorkspaceError(postmortemRefusal);
  if (!why) await deps.checkRemovable(ws);
  // Not from the state alone: shipped + newly abandoned PR files read `shipped`, and a retry reads
  // `closed-out`; neither may post "Shipped:" or delete branches.
  const abandoned =
    !!why ||
    life.state === "abandoned" ||
    (life.state === "closed-out" && life.prs.some((p) => p.status === "abandoned"));

  const lines: string[] = [];
  const refs = issueRefsOf(cfg);
  let issueLine = "none";
  if (refs.length) {
    const comment = why && !retry && abandonComment(ws, why);
    // A tracker refusal or no project for the ref is a warning here, not a stopped close-out.
    issueLine = await eachIssue(refs, (ref) =>
      withTracking(cfg, ref, deps, async ({ tracker, statuses }) => {
        if (why && !retry && keepOpen) return reopenIssue(tracker, ref, comment || why);
        if (why && !retry)
          return moveIssue(tracker, ref, "abandoned", statuses, {
            comment: comment || why,
            alwaysComment: true,
          });
        if (abandoned) {
          // A retry: the first run already commented.
          const current = (await tracker.fetchIssue(ref))?.status ?? "";
          return `${ref} left ${current || "as is"} (abandoned)`;
        }
        if (noPr && life.state !== "closed-out")
          // alwaysComment: the issue may already be Done (SW-261 was), and the reason still belongs on it.
          // Not on a retry, which would post it twice.
          return (
            (await moveIssue(tracker, ref, "done", statuses, {
              comment: `No PR needed: ${noPr}`,
              alwaysComment: true,
            })) || `${ref} left as is (no done status configured)`
          );
        return (
          (await moveIssue(tracker, ref, "done", statuses, {
            comment: shippedComment(readPrFiles(ws).filter((f) => statusOf(f) === "shipped")),
          })) || `${ref} left as is (no done status configured)`
        );
      }),
    );
    lines.push(`Issue: ${issueLine}`);
  }

  const files = readPrFiles(ws);
  try {
    // Before removal: the transcripts it reads are keyed by this folder's path (SW-206).
    const outcome = abandoned ? "abandoned" : "shipped";
    const usage = await writeUsageSnapshot(ws, name, cfg, outcome);
    const context = await writeContextSnapshot(ws, name, cfg, outcome);
    // The team view (SW-1104): the record-branch push at removal shares this run's events.
    const slice = workspaceSlice(ws);
    if (slice.length) fs.writeFileSync(path.join(ws, "metrics.jsonl"), `${slice.join("\n")}\n`);
    writeLogRecord(ws);
    const coverage = writeCoverageSnapshot(
      ws,
      files.map((f) => ({ dir: f.dir, base: String(f.fm["base"] ?? "main") })),
    );
    fs.writeFileSync(
      path.join(ws, "closeout.md"),
      renderCloseout(
        files,
        issueLine,
        [
          why && `Abandoned: ${why}`,
          noPr && `No PR needed: ${noPr}`,
          skip
            ? `Post-mortem skipped: ${skip}`
            : fs.existsSync(postmortem) && "Post-mortem: postmortem.md",
          usage,
          context,
          coverage,
        ]
          .filter(Boolean)
          .join("\n") || undefined,
      ),
    );
  } catch (e) {
    // Removed while the issue moved, by something outside this lock (`werkmeister feature drop`, rm).
    if ((e as NodeJS.ErrnoException).code !== "ENOENT" || fs.existsSync(ws)) throw e;
    lines.push(`'${name}' is already closed out or removed: ${ws} is gone.`);
    releaseVscodeSessions(ws);
    return { command, output: lines.join("\n"), path: ws, terminals: [] };
  }
  const branches: Array<{ src: string; branch: string }> = [];
  // An adopted PR's branch was never this workspace's to delete; an abandoned one keeps them on origin
  // (removal deletes the local copies only where origin has their tip).
  for (const f of abandoned
    ? []
    : files.filter(
        (x) => (statusOf(x) === "merged" || statusOf(x) === "shipped") && !x.fm["adopted"],
      )) {
    const src = await deps.sourceOf(repoDir(ws, f.dir));
    if (src && f.fm["branch"]) branches.push({ src, branch: String(f.fm["branch"]) });
  }

  // Before removal: the cwd of a session in a deleted folder no longer matches it.
  const terminals = await deps.terminals(ws);
  lines.push((await deps.remove(name, abandoned)).output);

  // After removal, which already deleted the local branches (SW-1134): only origin's are left.
  for (const { src, branch } of branches) {
    const remote = await deps.run("git", [
      "-C",
      src,
      "ls-remote",
      "--exit-code",
      "--heads",
      "origin",
      branch,
    ]);
    if (remote.code === 0) {
      const del = await deps.run("git", ["-C", src, "push", "origin", "--delete", branch]);
      lines.push(
        del.code === 0 ? `deleted origin/${branch}` : `origin/${branch}: ${del.stderr.trim()}`,
      );
    } else {
      lines.push(`origin/${branch} already gone`);
    }
  }
  lines.push(...terminals);
  releaseVscodeSessions(ws);
  return { command, output: lines.filter(Boolean).join("\n"), path: ws, terminals };
}
