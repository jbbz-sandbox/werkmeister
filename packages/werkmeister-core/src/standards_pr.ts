/**
 * Changes to the standards by PR (SW-1516, docs/code-style-guide.md § Where standards live).
 *
 * The machine has one standards checkout and every workspace reads it live, so an edit there reaches
 * them all unreviewed. An edit is made in a worktree of it inside the workspace instead, on
 * a branch named after the workspace, and that worktree is gone once its PR is open.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { dotDir } from "./config.js";
import { SandboxError } from "./errors.js";
import { standardsDirPath } from "./global_config.js";
import { ProcError, runAsync } from "./proc.js";
import { baseRef, ensureGeneratedIgnored } from "./worktrees.js";

const LOCAL_TIMEOUT = 30; // seconds
const NETWORK_TIMEOUT = 60;

export interface StandardsEdit {
  /** The worktree. */
  dir: string;
  /** The standards folder in it: `dir`, or a subfolder when `overrides.standards_dir` is one. */
  tree: string;
  branch: string;
  /** False when the workspace already had this edit open. */
  opened: boolean;
}

export const standardsEditDir = (ws: string): string => path.join(dotDir(ws), "standards-edit");

/** Why removing *ws* would lose a standards edit, or null. */
export function standardsEditBlocker(ws: string): string | null {
  const dir = standardsEditDir(ws);
  return fs.existsSync(dir)
    ? `an unpublished standards edit is in ${dir}: publish it with \`werkmeister standards pr --title "<title>"\`, or delete the folder to drop it`
    : null;
}

// Not `<user>/<workspace>`: a code worktree of the standards repo has that one checked out.
export const standardsEditBranch = (ws: string): string =>
  `${os.userInfo().username}/${path.basename(ws)}-standards`;

const errorText = (e: unknown): string =>
  (e instanceof ProcError && e.stderr.trim()) || (e instanceof Error ? e.message : String(e));

const git = (dir: string, args: string[], timeout = LOCAL_TIMEOUT) =>
  runAsync(["git", "-C", dir, ...args], {
    capture: true,
    timeout,
    // A credential prompt would hang an agent's call; this fails it at once.
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });

/** git's trimmed stdout; throws with what it printed on stderr. */
async function must(dir: string, args: string[], timeout?: number): Promise<string> {
  const res = await git(dir, args, timeout);
  if (res.status !== 0)
    throw new SandboxError(
      res.stderr.trim() || `git ${args[0]} exited ${res.status} in ${dir}`,
      "STANDARDS_PR",
    );
  return res.stdout.trim();
}

const count = async (dir: string, ...range: string[]) =>
  Number(await must(dir, ["rev-list", "--count", ...range]));

/** The standards folder's place in its checkout (`""` or `sub/`), or null when it is not tracked in one with an origin. */
async function checkoutPrefix(): Promise<string | null> {
  const dir = standardsDirPath();
  if ((await git(dir, ["ls-files", "--error-unmatch", "."])).status !== 0) return null;
  if ((await git(dir, ["remote", "get-url", "origin"])).status !== 0) return null;
  return must(dir, ["rev-parse", "--show-prefix"]);
}

/**
 * The workspace's standards edit, opened when it has none: null when the standards folder has no
 * origin to open a PR on. A failed fetch throws, since an edit cut from an unknown base may conflict.
 */
export async function openStandardsEdit(ws: string): Promise<StandardsEdit | null> {
  const prefix = await checkoutPrefix();
  if (prefix === null) return null;
  const root = standardsDirPath();
  const dir = standardsEditDir(ws);
  const branch = standardsEditBranch(ws);
  const edit = { dir, tree: path.join(dir, prefix), branch };
  if (fs.existsSync(dir)) return { ...edit, opened: false };

  // No --prune, no auto gc: other workspaces read this checkout's refs (as defaultBaseRef).
  const fetch = ["-c", "gc.auto=0", "-c", "maintenance.auto=false", "fetch", "origin", "--quiet"];
  await must(root, fetch, NETWORK_TIMEOUT);
  const base = baseRef(root);
  // origin/<branch> outlives a merged branch without a prune, so ask origin itself.
  const remote = await must(root, ["ls-remote", "origin", `refs/heads/${branch}`]);

  ensureGeneratedIgnored(ws);
  await must(root, ["worktree", "prune"]);
  const local = (await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]))
    .status;
  if (local === 0 && (await count(root, branch, "--not", "--remotes=origin")) > 0) {
    // Commits a failed publish left behind.
    await must(root, ["worktree", "add", "--quiet", dir, branch]);
  } else {
    // shortcut: a squash-merged branch origin still has is reopened as is; delete merged branches on origin.
    const ours = remote && (await count(root, `origin/${branch}`, "--not", base)) > 0;
    const start = ours ? `origin/${branch}` : base;
    const add = ["worktree", "add", "--quiet", "--no-track", "-B", branch, dir, start];
    await must(root, add);
  }
  return { ...edit, opened: true };
}

export async function standardsEditDirty(edit: StandardsEdit): Promise<boolean> {
  return !!(await must(edit.dir, ["status", "--porcelain"]));
}

/** Drop the worktree, and its branch unless that holds commits origin lacks. */
export async function discardStandardsEdit(edit: StandardsEdit): Promise<void> {
  const root = standardsDirPath();
  await must(root, ["worktree", "remove", "--force", edit.dir]);
  if ((await count(root, edit.branch, "--not", "--remotes=origin")) === 0)
    await must(root, ["branch", "--quiet", "-D", edit.branch]);
}

/**
 * Commit the workspace's standards edit, push it, open its PR (or update the open one) and remove the
 * worktree. The PR is a draft while an added line still holds `TODO(graduate)`. Every step is skipped
 * when an earlier run did it, so a failed run is finished by running it again.
 */
export async function publishStandardsEdit(
  ws: string,
  { title, body = "" }: { title: string; body?: string },
): Promise<{ url: string; branch: string; draft: boolean }> {
  const dir = standardsEditDir(ws);
  if (!fs.existsSync(dir))
    throw new SandboxError(
      "No standards edit is open in this workspace. Open one with `werkmeister standards edit`.",
      "STANDARDS_PR",
    );
  const edit: StandardsEdit = { dir, tree: dir, branch: standardsEditBranch(ws), opened: false };
  const gh = async (...args: string[]) => {
    const cmd = ["gh", "pr", ...args];
    return (
      await runAsync(cmd, { capture: true, check: true, timeout: LOCAL_TIMEOUT, cwd: dir })
    ).stdout.trim();
  };
  const base = baseRef(dir);
  const dirty = await standardsEditDirty(edit);
  if (!dirty && (await count(dir, `${base}..HEAD`)) === 0) {
    await discardStandardsEdit(edit);
    throw new SandboxError(
      `Nothing to publish: the standards edit has no changes against ${base}, so it is closed.`,
      "STANDARDS_PR",
    );
  }
  try {
    if (dirty) {
      await must(dir, ["add", "--all"]);
      await must(dir, ["commit", "--quiet", "-m", title]);
    }
    const push = ["push", "--quiet", "origin", `HEAD:refs/heads/${edit.branch}`];
    await must(dir, push, NETWORK_TIMEOUT);

    const added = await must(dir, ["diff", "--unified=0", `${base}...HEAD`]);
    const draft = /^\+.*TODO\(graduate\)/m.test(added);
    const list = ["--head", edit.branch, "--state", "open", "--json", "url,isDraft"];
    const [open] = JSON.parse((await gh("list", ...list)) || "[]") as {
      url: string;
      isDraft: boolean;
    }[];
    let url = open?.url;
    if (!url) {
      const to = ["--base", base.replace(/^origin\//, ""), "--head", edit.branch];
      const text = ["--title", title, "--body", body];
      const out = await gh("create", ...to, ...text, ...(draft ? ["--draft"] : []));
      url = out.split("\n").pop() ?? "";
      if (!url.startsWith("http"))
        throw new SandboxError(`gh pr create printed no PR URL: ${out}`, "STANDARDS_PR");
    } else if (open.isDraft !== draft) {
      await gh("ready", url, ...(draft ? ["--undo"] : []));
    }
    await discardStandardsEdit(edit);
    return { url, branch: edit.branch, draft };
  } catch (e) {
    throw new SandboxError(
      `The standards PR is not finished: ${errorText(e)}\n` +
        `The edit is kept in ${dir}; rerun \`werkmeister standards pr --title "${title}"\`.`,
      "STANDARDS_PR",
    );
  }
}
