/**
 * `werkmeister pr autosquash` and `werkmeister pr rebase`: fold fixups and rebase this workspace's
 * own branches in a copy of the worktree, regenerating generated files at each commit when needed.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { containerOf, getReposRoot } from "./config.js";
import { AFTER_REVIEW, countFolds, handRebaseSteps, mergesFromBase } from "./pr_common.js";
import { type Deps, defaultDeps, readEnv } from "./pr_deps.js";
import {
  copyFolders,
  DROP_GIT_DIRS,
  inWorktreeCopy,
  type Regenerate,
  rebaseRoot,
  regenerateArgs,
  regenerateNeed,
} from "./pr_regenerate.js";
import { listPrFiles, ownBranch, ownWorktree, readPrFiles, strayWorkspace } from "./pr_state.js";
import { repoDirs } from "./standards.js";
import { shellQuote, toolBin } from "./tool_bins.js";
import { repoRel } from "./workspace_layout.js";
import { loadConfigFile } from "./workspace_prompts.js";

/**
 * Folds each `fixup!` commit into the commit it names, in this workspace's own worktrees:
 * `git rebase --autosquash` onto the merge-base with `origin/<base>`, with a no-op editor and hooks
 * off, set here rather than by the agent (auto mode denies `git -c` and refuses `GIT_SEQUENCE_EDITOR=`).
 * Refuses, and rewrites nothing in that worktree, unless: it is one of this workspace's own; it has
 * this workspace's `<user>/<workspace>` branch checked out; it is clean; and it holds no merge commit from
 * its base. A pushed branch folds too, and its line names `pr push` next.
 *
 * @param ws - The workspace folder.
 * @param only - A code worktree's directory name; omitted, every worktree.
 * @param deps - The services it uses; leave it at its default.
 * @returns `ok`, false when any worktree was refused or its rebase failed; `lines`, one per worktree.
 *
 * @example
 * ```ts
 * import { autosquash } from "werkmeister-core/sdk";
 *
 * const { ok, lines } = await autosquash("/work/my-workspace");
 * console.log(ok, lines.join("\n"));
 * ```
 */
export async function autosquash(
  ws: string,
  only?: string,
  deps: Deps = defaultDeps(),
): Promise<{
  /** False when any worktree was refused or its rebase failed. */
  ok: boolean;
  /** One line per worktree: folded, nothing to fold, refused and why, or failed. */
  lines: string[];
}> {
  const names = repoDirs(ws)
    .map((d) => path.basename(d))
    .filter((n) => !only || n === only);
  if (!names.length)
    return { ok: false, lines: [`No code worktree${only ? ` named ${only}` : ""} in ${ws}.`] };
  const lines: string[] = [];
  let ok = true;
  for (const name of names) {
    const line = await autosquashOne(ws, name, deps);
    if (line.startsWith("refused") || line.startsWith("failed")) ok = false;
    lines.push(`${name}: ${line}`);
  }
  return { ok, lines };
}

async function autosquashOne(ws: string, name: string, given: Deps): Promise<string> {
  const stray = strayWorkspace(ws);
  if (stray) return `refused: ${stray}`;
  const at = ownWorktree(ws, name, given.run);
  if ("why" in at)
    return `refused: ${at.unset ? at.why : `not one of this workspace's worktrees of a repo under ${getReposRoot()} (${at.why})`}`;
  const { dir } = at;
  const deps = { ...given, run: at.run };
  const git = (...args: string[]) => deps.run("git", ["-C", dir, ...args]);
  // shortcut: only the workspace's first branch; a `pr new` follow-up branch folds by hand until one needs it.
  const branch = ownBranch(ws);
  const head = (await git("rev-parse", "--abbrev-ref", "HEAD")).stdout.trim();
  if (head !== branch)
    return `refused: ${head || "no branch"} is checked out, not this workspace's ${branch}`;
  const status = await git("status", "--porcelain");
  if (status.code || status.stdout.trim())
    return `refused: not clean — commit first:\n${status.stdout.trimEnd() || status.stderr.trim()}`;
  const base = String(readPrFiles(ws).find((f) => f.dir === name)?.fm["base"] ?? "main");
  const range = await foldRange(ws, dir, name, branch, base, deps);
  if (typeof range === "string") return range;
  const { onto, n } = range;
  // SW-1346: regenerate: runs the branch's own build, which this pre-approved command never does;
  // only a fold that itself changes a generated file needs it.
  const { generated, entry } = await regenerateNeed(dir, name, onto, deps, true);
  const emptyFold = entry && (await hasEmptyFold(dir, onto, deps));
  if (entry && (generated.length || emptyFold))
    return `refused: ${generated.length ? `the fold changes generated ${generated.join(", ")}, which needs` : "an empty fixup asks for"} ${entry[0]}'s regenerate: at each commit, and that runs the branch's own build: run werkmeister pr rebase --autosquash ${name} (it asks first), which folds the same way and regenerates`;
  const folds = () => countFolds(dir, onto, deps);
  const tree = (await git("rev-parse", "HEAD^{tree}")).stdout.trim();
  let rebase: Awaited<ReturnType<typeof git>>;
  try {
    // SW-1586: in a copy, since `rebase --abort` here would erase an edit made since the check above.
    rebase = await inWorktreeCopy(ws, dir, undefined, deps, async ({ tryGit, land }) => {
      const r = await tryGit(
        "-c",
        "sequence.editor=true",
        "-c",
        "core.editor=true",
        "rebase",
        "-q",
        // Before git 2.44 `--autosquash` needs `-i`; the no-op sequence editor keeps it non-interactive.
        "-i",
        "--autosquash",
        "--no-update-refs",
        onto,
      );
      if (!r.code) await land("the rebase ran");
      return r;
    });
  } catch (e) {
    return `failed: ${e instanceof Error ? e.message : String(e)}\nThe branch was not moved. Commit any edit of yours, then rerun werkmeister pr autosquash ${name}.`;
  }
  if (rebase.code)
    return `failed: the rebase stopped and was aborted, so the branch is as it was:\n${(rebase.stderr || rebase.stdout).trim()}`;
  if (await folds())
    return `failed: a fixup! commit is still there: git -C ${repoRel(ws, name)} log --oneline`;
  if ((await git("rev-parse", "HEAD^{tree}")).stdout.trim() !== tree)
    return `failed: the tree changed — check git -C ${repoRel(ws, name)} reflog`;
  const log = (await git("log", "--oneline", `origin/${base}..HEAD`)).stdout.trimEnd();
  // The tracking ref `pr open`'s push left: no network call from this pre-approved command.
  const pushed = (
    await git("rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`)
  ).stdout.trim();
  return `folded ${n} commit(s), tree unchanged:\n${log}${pushed ? `\n  Next: werkmeister pr push ${name} (the branch is on origin), then, ${AFTER_REVIEW}, werkmeister pr gate --tests.` : ""}`;
}

// SW-1292: a rebase left union-merged snapshots stale under each commit; Q4 keeps regenerate: registry-only.
/**
 * `werkmeister pr rebase [repo]`. Rebases each of this workspace's code branches onto its local
 * `origin/<base>` (fetch first). When the branch touches a file `.gitattributes` marks
 * `linguist-generated`, each rebased commit runs the repo's registry `regenerate:` in its service's
 * container and amends the result in, so no commit keeps a stale union-merged snapshot. `regenerate:`
 * comes from the machine registry only, never the branch's fragment, as the gate's `test:` does.
 *
 * @example
 * ```ts
 * import { rebasePrs } from "werkmeister-core/sdk";
 *
 * const { ok, lines } = await rebasePrs("/work/my-workspace", "app");
 * console.log(ok, lines.join("\n"));
 * ```
 */
export async function rebasePrs(
  ws: string,
  only?: string,
  deps: Deps = defaultDeps(),
  /** Fold each `fixup!` onto the merge-base instead, as `pr autosquash` does, regenerating at each commit. */
  autosquash = false,
): Promise<{
  /** False when any worktree was refused or its rebase failed. */
  ok: boolean;
  /** One line per worktree: rebased (and what was regenerated), nothing to rebase, refused and why, or failed. */
  lines: string[];
}> {
  const names = repoDirs(ws)
    .map((d) => path.basename(d))
    .filter((n) => !only || n === only);
  if (!names.length)
    return { ok: false, lines: [`No code worktree${only ? ` named ${only}` : ""} in ${ws}.`] };
  const lines: string[] = [];
  let ok = true;
  for (const name of names) {
    const line = await rebaseOne(ws, name, deps, autosquash);
    if (line.startsWith("refused") || line.startsWith("failed")) ok = false;
    lines.push(`${name}: ${line}`);
  }
  return { ok, lines };
}

async function rebaseOne(
  ws: string,
  name: string,
  given: Deps,
  autosquash: boolean,
): Promise<string> {
  const stray = strayWorkspace(ws);
  if (stray) return `refused: ${stray}`;
  const at = ownWorktree(ws, name, given.run);
  if ("why" in at)
    return `refused: ${at.unset ? at.why : `not one of this workspace's worktrees of a repo under ${getReposRoot()} (${at.why})`}`;
  const { dir } = at;
  const deps = { ...given, run: at.run };
  const git = (...args: string[]) => deps.run("git", ["-C", dir, ...args]);
  // shortcut: only the workspace's first branch, as autosquash; a `pr new` follow-up rebases by hand.
  const branch = ownBranch(ws);
  const head = (await git("rev-parse", "--abbrev-ref", "HEAD")).stdout.trim();
  if (head !== branch)
    return `refused: ${head || "no branch"} is checked out, not this workspace's ${branch}`;
  const status = await git("status", "--porcelain");
  if (status.code || status.stdout.trim())
    return `refused: not clean — commit first:\n${status.stdout.trimEnd() || status.stderr.trim()}`;
  const base = String(listPrFiles(ws).find((f) => f.dir === name)?.fm["base"] ?? "main");
  let onto = `origin/${base}`;
  if (autosquash) {
    // SW-1346: `pr autosquash`'s fold, onto the merge-base, with the regenerate step below.
    const range = await foldRange(ws, dir, name, branch, base, deps);
    if (typeof range === "string") return range;
    onto = range.onto;
  } else {
    const behind = await git("rev-list", "--count", `HEAD..${onto}`);
    if (behind.code) return `failed: cannot read ${onto}: ${behind.stderr.trim()}`;
    if (behind.stdout.trim() === "0")
      return `nothing to rebase: HEAD already holds ${onto} (fetch it first: git -C ${repoRel(ws, name)} fetch origin ${base})`;
  }
  const { generated, entry } = await regenerateNeed(dir, name, onto, deps);
  let regenerate: Regenerate | undefined;
  let exec: string[] = [];
  let note = "";
  if (generated.length || (entry && autosquash && (await hasEmptyFold(dir, onto, deps)))) {
    if (!entry) {
      note = `\n  It changes generated ${generated.join(", ")}, and no service of ${name} has a regenerate: in the machine registry: regenerate and amend each commit by hand.`;
    } else {
      const feature = String(loadConfigFile(ws, null)["feature"] ?? readEnv(ws, "FEATURE")).trim();
      const container = containerOf(feature, entry[0]);
      const root = rebaseRoot(ws, dir);
      const args = await regenerateArgs(ws, dir, root, container, entry, deps);
      if (typeof args === "string") return args;
      regenerate = { args, root };
      // As execRun's docker: the rebase's exec shell gets childEnv's PATH, where /usr/bin beats a fake.
      const inContainer = [toolBin("docker"), ...args].map(shellQuote).join(" ");
      const drop = DROP_GIT_DIRS.map(shellQuote).join(" ");
      // `stay`, between the steps git runs by itself: a build can take minutes, and a link would lead the next one out.
      const folders = copyFolders(root).map(shellQuote).join(" ");
      // It kills the git that runs it: told that the step failed, that git would write its stopped rebase through the link.
      const noLink = `for at in ${folders}; do [ ! -L "$at" ] || kill -KILL $PPID $$; done`;
      // Also after a failed run: the conflict check below runs git in the copy.
      const step = `${noLink}; ${inContainer}; ran=$?; ${drop} && (exit $ran)`;
      exec = ["--exec", `${step} && { ${noLink}; } && git commit -q --amend --no-edit -a`];
      note = `\n  Regenerated ${generated.join(", ") || "the generated files"} at each commit with ${entry[0]}'s regenerate: in a throwaway container of ${container}'s image.`;
    }
  }
  const rerun = `rerun werkmeister pr rebase ${autosquash ? "--autosquash " : ""}${name}.`;
  const ontoSha = (await git("rev-parse", onto)).stdout.trim();
  let conflicts = "";
  let rebase: Awaited<ReturnType<typeof git>>;
  try {
    rebase = await inWorktreeCopy(ws, dir, regenerate, deps, async ({ git, tryGit, land }) => {
      const r = await tryGit(
        "-c",
        "sequence.editor=true",
        "-c",
        "core.editor=true",
        "rebase",
        "-q",
        // Before git 2.44 `--autosquash` needs `-i`; the no-op sequence editor keeps it non-interactive.
        ...(autosquash ? ["-i", "--autosquash"] : []),
        "--no-update-refs",
        ...exec,
        ontoSha,
      );
      if (r.code)
        conflicts = (
          await tryGit("diff", "--ignore-submodules=dirty", "--name-only", "--diff-filter=U")
        ).stdout.trim();
      else {
        await land("the rebase ran");
        // `commit -a` leaves out a file regenerate: newly makes, and the copy goes.
        // One the worktree still has is an ignored file main stopped ignoring.
        const made = (await git("ls-files", "-z", "--others", "--exclude-standard"))
          .split("\0")
          .filter((f) => f && !fs.existsSync(path.join(dir, f)));
        if (made.length)
          note += `\n  regenerate: also made ${made.join(", ")}, which no commit holds: run it in the worktree and commit that.`;
      }
      return r;
    });
  } catch (e) {
    return `failed: ${e instanceof Error ? e.message : String(e)}\nThe branch was not moved. Commit any edit of yours, then ${rerun}`;
  }
  if (rebase.code) {
    let next = "";
    if (conflicts && autosquash)
      next = `\nA commit does not apply cleanly once the fixups are folded: change the fixup, then ${rerun}`;
    else if (conflicts) {
      const wt = repoRel(ws, name);
      next = `\n${handRebaseSteps(wt, base)}`;
      next += exec.length
        ? `\nThe branch changes generated ${generated.join(", ")}: in a conflict there keep the base's side (the HEAD half). After the rebase, regenerate at each commit (the second command asks first):\n  git -C ${wt} commit --fixup HEAD --allow-empty\n  werkmeister pr rebase --autosquash ${name}`
        : note;
    } else if (exec.length)
      next = `\nNo file conflicts: fix the regenerate: failure above, then ${rerun}`;
    return `failed: the rebase stopped and was aborted, so the branch is as it was:\n${(conflicts ? `conflicts: ${conflicts.split("\n").join(", ")}\n` : "") + (rebase.stderr || rebase.stdout).trim()}${next}`;
  }
  if (autosquash && (await countFolds(dir, onto, deps)))
    return `failed: a fixup! commit is still there: git -C ${repoRel(ws, name)} log --oneline`;
  const pushed = (
    await git("rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`)
  ).stdout.trim();
  const log = (await git("log", "--oneline", `${onto}..HEAD`)).stdout.trimEnd();
  return `rebased onto ${onto}:\n${log}${note}\n  Next: ${pushed ? `werkmeister pr push ${name}, then, ${AFTER_REVIEW}, ` : ""}werkmeister pr gate --tests.`;
}

/**
 * `pr autosquash`'s checks before a fold, shared with `pr rebase --autosquash` (SW-1346): no merge commit
 * from the base, a merge-base, and a fixup to fold. The merge-base and the fold count, or the line to print.
 * A pushed branch folds too: `pr push` takes the rewrite when it only modifies the PR's commits (SW-1062).
 */
async function foldRange(
  ws: string,
  dir: string,
  name: string,
  branch: string,
  base: string,
  deps: Deps,
): Promise<{ onto: string; n: number } | string> {
  const git = (...args: string[]) => deps.run("git", ["-C", dir, ...args]);
  const merges = await mergesFromBase(dir, base, deps.run);
  if (merges !== 0)
    return `refused: ${merges === null ? "cannot count" : merges} merge commit(s) from origin/${base} — rebase instead: git -C ${repoRel(ws, name)} rebase --no-update-refs origin/${base}`;
  const mb = await git("merge-base", "HEAD", `origin/${base}`);
  if (mb.code) return `failed: no merge-base with origin/${base}: ${mb.stderr.trim()}`;
  const onto = mb.stdout.trim();
  const n = await countFolds(dir, onto, deps);
  if (!n) return `nothing to fold: no fixup! commit since origin/${base}`;
  return { onto, n };
}

/**
 * SW-1379: does `<onto>..HEAD` hold an empty fixup? The hand steps end with one to ask for the regenerate: when
 * every conflict in a generated file took the base's copy, the branch no longer changes it, though its sources do.
 */
async function hasEmptyFold(dir: string, onto: string, deps: Deps): Promise<boolean> {
  const args = ["log", "--format=%x00", "--name-only", "-E", "--grep=^(fixup|squash|amend)! "];
  return (await deps.run("git", ["-C", dir, ...args, `${onto}..HEAD`])).stdout
    .split("\0")
    .slice(1)
    .some((files) => !files.trim());
}
