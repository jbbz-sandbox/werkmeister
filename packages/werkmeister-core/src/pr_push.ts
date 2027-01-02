/** `werkmeister pr push`: force-pushes an open PR's rewritten branch with a lease, after checking what it would drop. */

import * as path from "node:path";

import { getReposRoot } from "./config.js";
import { baseMoved } from "./pr_base_moved.js";
import { AFTER_REVIEW, mergesFromBase } from "./pr_common.js";
import { type Deps, defaultDeps } from "./pr_deps.js";
import { releaseHold } from "./pr_hold.js";
import {
  isOwnBranch,
  ownBranch,
  ownWorktree,
  type PrFile,
  readPrFiles,
  reason,
  statusOf,
  strayFile,
  writePrFields,
} from "./pr_state.js";
import { repoRel } from "./workspace_layout.js";

/**
 * SW-1062: null when HEAD holds the same PR commits as *head*, in order, each kept or modified as a fold
 * or rebase leaves them: their subjects since `origin/<base>` match. Else what differs ("" when it can't
 * compare). Subjects, not `git range-diff`: its patch-similarity pairing splits a fixup that rewrites
 * most of a small commit into a dropped one and an added one.
 */
async function rewriteOutsidePr(
  dir: string,
  base: string,
  head: string,
  deps: Deps,
): Promise<string | null> {
  const subjects = async (tip: string) => {
    const r = await deps.run("git", [
      "-C",
      dir,
      "log",
      "--reverse",
      "--no-merges",
      "--format=%s",
      `origin/${base}..${tip}`,
    ]);
    return r.code ? null : r.stdout.split("\n").filter(Boolean);
  };
  const [theirs, ours] = [await subjects(head), await subjects("HEAD")];
  if (!theirs?.length || !ours) return "";
  if (theirs.length === ours.length && theirs.every((s, i) => s === ours[i])) return null;
  return [
    ...theirs.filter((s) => !ours.includes(s)).map((s) => `dropped: ${s}`),
    ...ours.filter((s) => !theirs.includes(s)).map((s) => `added: ${s}`),
  ].join("\n");
}

/**
 * Force-pushes each open PR's rewritten branch with a lease, so a session can finish rule 5's
 * fix without the person. After a conflict the lease is the PR file's `conflict_head:`, the PR head the
 * conflict wake saw (a fetch can't move it), and becomes the pushed head after a push. With none (a CI
 * fix folded in, a `pr rebase`), the lease is origin's head as read here, and HEAD must hold the same PR
 * commits by subject, in order (none dropped or added). Refuses, and pushes nothing for that file, unless: the worktree is one of
 * this workspace's own (checked without git); the branch is this workspace's own (the PR file's `branch:`, checked out, `<user>/<workspace>[-<slug>]`, not the
 * base); the worktree is clean; it holds no merge commit from its base; origin's branch is still
 * the `conflict_head:` when there is one; and this branch once held the lease (its reflog).
 *
 * @param ws - The workspace folder.
 * @param only - A code worktree's directory name or a PR file's name, as for `pr gate`.
 * @param deps - The services it uses; leave it at its default.
 * @returns `ok`, false when any file was refused or its push failed; `lines`, one per PR file.
 *
 * @example
 * ```ts
 * import { pushPrs } from "werkmeister-core/sdk";
 *
 * const { ok, lines } = await pushPrs("/work/my-workspace");
 * console.log(ok, lines.join("\n"));
 * ```
 */
export async function pushPrs(
  ws: string,
  only?: string,
  deps: Deps = defaultDeps(),
): Promise<{
  /** False when any PR file was refused or its push failed. */
  ok: boolean;
  /** One line per PR file: pushed, refused and why, or failed. */
  lines: string[];
}> {
  const all = readPrFiles(ws);
  // Not selectFiles: it keeps a file named by *only* whatever its status, and its refusal says "set approved".
  const files = all.filter(
    (f) => (!only || f.stem === only || f.dir === only) && statusOf(f) === "open",
  );
  if (!files.length)
    return {
      ok: false,
      lines: [`No open PR to push${only ? ` for ${only}` : ""} (a PR file with status: open).`],
    };
  const lines: string[] = [];
  let ok = true;
  for (const f of files) {
    let sha = "";
    let baseNews = async () => "";
    const line = await pushOne(ws, all, f, deps, (head, moved) => {
      sha = head;
      baseNews = moved;
    });
    if (line.startsWith("refused") || line.startsWith("failed")) ok = false;
    lines.push(`${f.stem}: ${line}`);
    const fixing = reason(f.fm["fixing"]);
    // SW-1696: only a push that moved the branch can have put the fix `pr hold` waits for on the PR.
    if (fixing && line.startsWith("pushed")) {
      const held = await releaseHold(ws, f, deps.run, { sha, sleep: deps.sleep });
      lines.push(`${f.stem}: ${held.line}`);
      if (!held.ok) ok = false;
    } else if (fixing)
      lines.push(
        `${f.stem}: still on hold: ${fixing} (if the fix is on the PR: werkmeister pr hold ${f.stem} --done)`,
      );
    // Last: its fetch can take a minute, and the PR must not stay a draft if the command is stopped in it.
    const news = await baseNews();
    if (news) lines.push(`${f.stem}: ${news}`);
  }
  return { ok, lines };
}

async function pushOne(
  ws: string,
  all: PrFile[],
  f: PrFile,
  given: Deps,
  onPushed: (sha: string, moved: () => Promise<string>) => void,
): Promise<string> {
  const stray = strayFile(ws, f);
  if (stray) return `refused: ${stray}`;
  const at = ownWorktree(ws, f.dir, given.run);
  if ("why" in at && at.unset) return `refused: ${at.why}`;
  if ("why" in at)
    return `refused: ${f.dir || "the PR file's worktree"} is not one of this workspace's worktrees of a repo under ${getReposRoot()} (${at.why}; a standalone clone keeps its git config in the workspace, so push it by hand)`;
  const { dir } = at;
  const deps = { ...given, run: at.run };
  const branch = String(f.fm["branch"] ?? "");
  const base = String(f.fm["base"] ?? "main");
  const git = (...args: string[]) => deps.run("git", ["-C", dir, ...args]);
  const own = ownBranch(ws);
  if (!isOwnBranch(branch, own, all))
    return `refused: ${branch || "no branch:"} is not this workspace's own ${own} branch (or a \`pr new\` follow-up of it)`;
  const head = (await git("rev-parse", "--abbrev-ref", "HEAD")).stdout.trim();
  if (head !== branch)
    return `refused: ${f.dir} has ${head || "no branch"} checked out, not ${branch}`;
  const status = await git("status", "--porcelain");
  if (status.code || status.stdout.trim())
    return `refused: ${f.dir} is not clean — commit first:\n${status.stdout.trimEnd() || status.stderr.trim()}`;
  const merges = await mergesFromBase(dir, base, deps.run);
  if (merges !== 0)
    return `refused: ${merges === null ? "cannot count" : merges} merge commit(s) from origin/${base} — rebase instead: git -C ${repoRel(ws, f.dir)} rebase --no-update-refs origin/${base}`;
  // SW-890: never origin/<branch>: a full fetch moves it onto a reviewer's commit, and the lease then drops it.
  const flagged = reason(f.fm["conflict_head"]);
  const remote = await git("ls-remote", "origin", `refs/heads/${branch}`);
  const live = remote.stdout.split(/\s/)[0] ?? "";
  // A commit pushed before the wake is in the lease but was never in this branch, so the rebase lacks it.
  // shortcut: reads the newest 500 reflog entries; a branch rewritten more often than that refuses, push by hand.
  const log = await git("log", "-g", "-n", "500", "--format=%H", `refs/heads/${branch}`);
  const entries = log.code ? [] : log.stdout.split("\n").filter(Boolean);
  const held = async (sha: string) => {
    const unseen = entries.length
      ? await git("rev-list", "-n", "1", sha, "--not", ...entries)
      : null;
    return !!unseen && !unseen.code && !unseen.stdout.trim();
  };
  // SW-1062: with no conflict flagged (a CI fix, a `pr rebase`) the lease is the PR head read here, and
  // the reflog and same-commits checks stand in for the wake's record. A conflict_head an earlier push
  // left behind, which a later `git push` of this branch's own commits moved past, takes that path too.
  const stale = !!flagged && !remote.code && !!live && live !== flagged && (await held(live));
  if (flagged && !stale && (remote.code || live !== flagged))
    return `refused: origin's ${branch} is ${live || "unreadable"}, not ${flagged}, the head the conflict wake saw — someone pushed to the PR since. \`git -C ${repoRel(ws, f.dir)} fetch origin ${branch}\`, rebase keeping their commits (\`git -C ${repoRel(ws, f.dir)} log ${flagged}..origin/${branch}\` lists them), then ask the person to push: \`git -C ${repoRel(ws, f.dir)} push --force-with-lease=${branch}:${live || "<origin's head>"} origin ${branch}\``;
  if (!flagged && (remote.code || !live))
    return `refused: cannot read origin's ${branch}${remote.code ? `: ${(remote.stderr || remote.stdout).trim()}` : " (not pushed: use werkmeister pr open)"}`;
  const check = !flagged || stale;
  const lease = check ? live : flagged;
  if (!(await held(lease)))
    return `refused: origin's ${branch} is ${lease}, which ${f.dir}'s ${branch} never held — someone pushed to the PR before the conflict, and your rebase would drop it. \`git -C ${repoRel(ws, f.dir)} fetch origin ${branch} && git -C ${repoRel(ws, f.dir)} rebase origin/${branch}\` (keeps their commits), rebase onto origin/${base} again, then rerun`;
  if (check) {
    const odd = await rewriteOutsidePr(dir, base, lease, deps);
    if (odd !== null)
      return `refused: the rewrite drops or adds commits, or rewords or reorders them, relative to origin's ${branch} (${lease.slice(0, 12)}), so it is not a CI fix or rebase of the PR's own commits${odd ? `:\n${odd}` : ""}\npush new commits with \`git push\`; for anything else (an \`amend!\` reword too) ask the person`;
  }
  const pushed = (await git("rev-parse", "HEAD")).stdout.trim();
  if (pushed === live) return `nothing to push: origin's ${branch} is already ${live.slice(0, 12)}`;
  const push = await git(
    "push",
    "--no-verify",
    `--force-with-lease=${branch}:${lease}`,
    "origin",
    branch,
  );
  if (push.code) return `failed: ${(push.stderr || push.stdout).trim()}`;
  onPushed(pushed, () => baseMoved(dir, base, deps.run));
  if (check)
    return `pushed ${branch} (lease ${lease.slice(0, 12)}); ${AFTER_REVIEW}, rerun the gate's tests`;
  const swapped = strayFile(ws, f);
  if (swapped)
    return `failed: pushed ${branch}, but its conflict_head: is not recorded: ${swapped}`;
  // A second push in the same fix (the gate's tests failed, amend) leases on what this push put there.
  writePrFields(f, { conflict_head: pushed });
  // Not committed here: an agent can point the workspace folder's own `.git` at another workspace's, or at a git
  // config that runs commands (SW-1709).
  return `pushed ${branch} (lease ${lease.slice(0, 12)}); ${AFTER_REVIEW}, rerun the gate's tests\ncommit ${path.relative(ws, f.path)} on the record branch: it holds the pushed head`;
}
