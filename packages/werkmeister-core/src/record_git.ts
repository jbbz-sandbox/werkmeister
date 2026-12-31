/**
 * Git in a workspace's own folder, its record (SW-1731). An agent or a container can replace the folder's `.git`,
 * and record commits run on the host, some with no person present: a swapped one could move another workspace's
 * branch or run a command its config names.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getReposRoot, workspacesRoot } from "./config.js";
import { type ProcError, type RunResult, run } from "./proc.js";

/**
 * Whether a git config may turn `extensions.worktreeConfig` on: a line names it and is not, as a whole, a comment,
 * another key's value, a plain `[branch "…"]` header or the key plainly off. Refusing one too many is safe.
 */
export const mayUseWorktreeConfig = (config: string) =>
  config
    .split("\n")
    .some(
      (line) =>
        /worktreeconfig/i.test(line) &&
        !/^\s*(?:[#;]|(?!worktreeconfig\b)[a-z][a-z0-9-]*\s*=|\[branch "[^"\\]*"\]\s*$|worktreeconfig\s*=\s*(?:false|no|off|0)\s*$)/i.test(
          line,
        ),
    );

/** The real git folder of *dir*, a worktree of a repo under the repos root, or why it isn't one. Plain fs: no git runs. */
export function worktreeGitdir(dir: string): { gitdir: string } | { why: string } {
  let text: string;
  let fd: number | undefined;
  try {
    // Without O_NONBLOCK, opening a pipe waits for a writer, who picks when the check goes on (SW-1731).
    fd = fs.openSync(path.join(dir, ".git"), fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    if (!fs.fstatSync(fd).isFile()) return { why: "a clone, not a worktree" }; // a `.git` folder
    text = fs.readFileSync(fd, "utf8");
  } catch {
    return { why: "its .git cannot be read" };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  // Read as git does: the whole file is one path, and a symlink in it is followed before the `..` after it (SW-1651).
  const link = /^gitdir: ([^\r\n]+)[\r\n]*$/.exec(text)?.[1] ?? "";
  // Node reads every byte that isn't UTF-8 as this character; git would follow the byte itself.
  if (link.includes("\uFFFD")) return { why: "its .git is not UTF-8" };
  let gitdir: string;
  let rel: string;
  let real: string;
  try {
    gitdir = fs.realpathSync.native(path.isAbsolute(link) ? link : `${dir}/${link}`);
    rel = path.relative(fs.realpathSync.native(getReposRoot()), gitdir);
    real = fs.realpathSync.native(dir);
  } catch {
    return { why: "its .git leads nowhere" };
  }
  // By default workspaces and repos share a root, so the workspace itself could pose as the source repo.
  if ((real + path.sep).startsWith(path.resolve(gitdir, "../../..") + path.sep))
    return { why: "a worktree of a repo that holds it" };
  return /^(?!\.\.[/\\])[^/\\]+[/\\]\.git[/\\]worktrees[/\\][^/\\]+$/.test(rel)
    ? { gitdir }
    : { why: "not a worktree of a repo under the repos root" };
}

/**
 * Why *ws* is not a real workspace, or null. The folder's name says which branch is its own, so one an agent made
 * inside its workspace doesn't count (SW-1709). A worktree's `gitdir` back-link proves nothing: containers can write it.
 */
export function strayWorkspace(ws: string): string | null {
  const root = workspacesRoot();
  const real = fs.existsSync(root) ? fs.realpathSync(root) : root;
  return path.dirname(fs.realpathSync(ws)) === real
    ? null
    : `${ws} is not a workspace directly in ${real}`;
}

/** The branch init gives *ws*, by its real folder name: a link's name could be another workspace's. */
export const ownBranch = (ws: string): string =>
  `${os.userInfo().username}/${path.basename(fs.realpathSync(ws))}`;

export interface RecordGit {
  /** Tells git the folders checked here, so a `.git` swapped after the check changes nothing. */
  pin: Record<string, string>;
  /** Pathspecs for `git add`: it runs git in each submodule, whose config the workspace writes. */
  skip: string[];
}

/**
 * How to run git in *ws*'s record, or why it must not run; null when the folder has no `.git`. The check is plain
 * fs, so no git runs on a `.git` that isn't the workspace's own worktree of the record repo.
 * shortcut: git still finds refs through the git folder's `commondir`, as in `ownWorktree`, and a container that
 * mounts the repos folder can rewrite HEAD there after the check; revisit when that folder is no longer mounted.
 * shortcut: a submodule added to the index after `skip` is read is not skipped; SW-1762 gives git a private index.
 * shortcut: a command the owner's own git config names by a relative path, other than hooks, is found in the
 * workspace; refuse those too when a record repo needs one.
 */
export function recordGit(ws: string): RecordGit | { why: string } | null {
  const not = (why: string) => ({ why: `its .git is not this workspace's own (${why})` });
  const dotGit = path.join(ws, ".git");
  // existsSync follows a link, so a broken one is there too, and is no plain folder's missing `.git`.
  if (!fs.existsSync(dotGit))
    return fs.lstatSync(dotGit, { throwIfNoEntry: false })
      ? not("a link that leads nowhere")
      : null;
  const stray = strayWorkspace(ws);
  if (stray) return { why: stray };
  const git = worktreeGitdir(ws);
  if ("why" in git) return not(git.why);
  const { gitdir } = git;
  // Git names it after the folder, plus a number when taken. The code worktrees are on a branch of the same name.
  const name = path.basename(fs.realpathSync(ws));
  const at = path.basename(gitdir);
  if (!at.startsWith(name) || !/^\d*$/.test(at.slice(name.length)))
    return not(`it is the worktree ${at}`);
  const branch = ownBranch(ws);
  const common = path.resolve(gitdir, "../..");
  const config = path.join(common, "config");
  try {
    const head = fs.readFileSync(path.join(gitdir, "HEAD"), "utf8").trim();
    if (head !== `ref: refs/heads/${branch}`) return not(`${head} is checked out, not ${branch}`);
    // With it on, git also reads `config.worktree` from the git folder the containers can write.
    if (mayUseWorktreeConfig(fs.readFileSync(config, "utf8")))
      return {
        why: `${config} sets extensions.worktreeConfig, which record commits do not support: when no config.worktree file is in use, run git -C ${path.dirname(common)} config --unset extensions.worktreeConfig`,
      };
  } catch (e) {
    return not((e as Error).message);
  }
  const pin = { GIT_DIR: gitdir, GIT_COMMON_DIR: common, GIT_WORK_TREE: path.resolve(ws) };
  let index: RunResult;
  let hooks: string;
  try {
    // The whole index, about 100 bytes a file: a committed build output passes Node's 1 MiB default.
    const opts = { capture: true, check: true, pin, maxBuffer: 1 << 28 };
    index = run(["git", "-C", ws, "ls-files", "--stage", "-z"], opts);
    hooks = run(["git", "-C", ws, "rev-parse", "--git-path", "hooks"], opts).stdout.trimEnd();
  } catch (e) {
    const { stderr, message } = e as ProcError;
    return { why: `cannot read its index or hooks path: ${stderr?.trim() || message}` };
  }
  // Git looks for a relative hooks path in the work tree, where the workspace writes the hooks.
  const inside = (p: string) => (p + path.sep).startsWith(fs.realpathSync(ws) + path.sep);
  if (
    !path.isAbsolute(hooks) ||
    inside(hooks) ||
    (fs.existsSync(hooks) && inside(fs.realpathSync(hooks)))
  )
    return {
      why: `core.hooksPath is ${hooks}, which git finds inside the workspace, and a record commit would run the hooks there: set it to a full path outside the workspaces`,
    };
  const submodules = index.stdout.split("\0").filter((entry) => entry.startsWith("160000 "));
  // Git would not match the name as Node reads it, so the skip below would skip nothing.
  if (submodules.some((entry) => entry.includes("\uFFFD")))
    return { why: "a submodule's path is not UTF-8" };
  return {
    pin,
    skip: submodules.map((entry) => `:(exclude,literal)${entry.slice(entry.indexOf("\t") + 1)}`),
  };
}
