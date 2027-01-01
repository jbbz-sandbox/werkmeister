/**
 * Git in a workspace's own folder, its record (SW-1731). An agent or a container can replace the folder's `.git`,
 * and record commits run on the host, some with no person present: a swapped one could move another workspace's
 * branch or run a command its config names.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getReposRoot, workspacesRoot } from "./config.js";
import { loadWorkspaceRepo, recordCloneNames } from "./global_config.js";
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
}

/**
 * How to run git in *ws*'s record, or why it must not run; null when the folder has no `.git`. The check is plain
 * fs, so no git runs on a `.git` that isn't the workspace's own worktree of the record repo.
 * A git call that reads the index goes through {@link recordIndex} instead.
 * shortcut: git still finds refs through the git folder's `commondir`, as in `ownWorktree`, and a container that
 * mounts the repos folder can rewrite HEAD there after the check; revisit when that folder is no longer mounted.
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
  const at = path.basename(gitdir);
  const namedAfter = (folder: string) =>
    at.startsWith(folder) && /^\d*$/.test(at.slice(folder.length));
  if (!namedAfter(path.basename(fs.realpathSync(ws)))) return not(`it is the worktree ${at}`);
  // A code worktree's folder has its repo's name, which can be the workspace's too. Not "is it the record repo":
  // a workspace made before `overrides.workspace_repo` changed stays in its old one (SW-1764).
  const repo = path.basename(path.resolve(gitdir, "../../.."));
  if (namedAfter(repo) && !recordCloneNames(loadWorkspaceRepo()).includes(repo))
    return not(`it is a code worktree of ${repo}`);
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
  let hooks: string;
  try {
    hooks = checkedGit(ws, pin, ["rev-parse", "--git-path", "hooks"]).stdout.trimEnd();
  } catch (e) {
    return { why: `cannot read its hooks path: ${gitError(e)}` };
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
  return { pin };
}

/** For the index and its listing, about 100 bytes a file: a committed build output passes Node's 1 MiB default. */
const MAX_INDEX_BYTES = 1 << 28;

/** A hook that hangs would otherwise hold this process for good. */
const GIT_TIMEOUT_S = 120;

const checkedGit = (ws: string, pin: RecordGit["pin"], args: string[], input?: string): RunResult =>
  run(["git", "-C", ws, ...args], {
    capture: true,
    check: true,
    pin,
    input,
    timeout: GIT_TIMEOUT_S,
    maxBuffer: MAX_INDEX_BYTES,
  });

const gitError = (e: unknown) =>
  ((e as ProcError).code !== "ETIMEDOUT" && (e as ProcError).stderr?.trim()) ||
  (e as Error).message;

/** How long a record commit waits for another git's `index.lock`. Measured with four writers in a loop: 31 ms (SW-1762). */
const LOCK_WAIT_MS = 2000;

/** Copies a git index the workspace can write, so a pipe in its place must not block. A missing one is an empty index. */
function copyIndex(from: string, to: string): void {
  let fd: number;
  try {
    fd = fs.openSync(from, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_INDEX_BYTES)
      throw new Error(`${from} is not a file, or is over ${MAX_INDEX_BYTES} bytes`);
    fs.writeFileSync(to, fs.readFileSync(fd));
    // Git doubts a file as new as its index. With a later time on the copy, it misses an edit of the same size.
    const time = Math.floor(stat.mtimeMs) / 1000;
    fs.utimesSync(to, time, time);
  } finally {
    fs.closeSync(fd);
  }
}

/** Each path in the index *pin* names, with its `ls-files --stage` lines: one, or up to three in a merge conflict. */
function indexEntries(ws: string, pin: RecordGit["pin"]): Map<string, string> {
  const entries = new Map<string, string>();
  // Quoted, so a name that isn't UTF-8 gets through Node unchanged, whatever the owner's config says.
  const args = ["-c", "core.quotePath=true", "ls-files", "--stage"];
  for (const line of checkedGit(ws, pin, args).stdout.split("\n").filter(Boolean)) {
    const name = line.slice(line.indexOf("\t") + 1);
    entries.set(name, `${entries.get(name) ?? ""}${line}\n`);
  }
  return entries;
}

/** `--index-info` lines for each path that differs in *mine*, but not for one that differs in *theirs* too: theirs is newer. */
function changesToKeep(
  before: Map<string, string>,
  mine: Map<string, string>,
  theirs: Map<string, string>,
): string {
  return [...new Set([...before.keys(), ...mine.keys()])]
    .filter((p) => mine.get(p) !== before.get(p) && theirs.get(p) === before.get(p))
    .map((p) => {
      const entry = mine.get(p) ?? "";
      // Mode 0 takes the path out first, every stage of it.
      const oid = (entry || (before.get(p) as string)).split(" ")[1];
      return `0 ${"0".repeat(oid.length)}\t${p}\n${entry}`;
    })
    .join("");
}

export interface RecordIndex extends RecordGit {
  /** Pathspecs for `git add`: it runs git in each submodule, whose config the workspace writes. */
  skip: string[];
  /** Puts what changed here in the workspace's index, except a path staged there meanwhile. */
  save(): void;
  /**
   * Commits *paths* from this index (all of it when empty), then does what `save` does. Throws when no commit was
   * made, or {@link CommitUnsure}; returns why when only the save failed.
   */
  commit(message: string, paths: string[]): string | null;
  /** Drops this index; what was not saved is lost. */
  close(): void;
}

/**
 * Runs *fn* while no other git can write the index *shared*. *fn* gets what puts a file in the index's place. All of
 * it is synchronous, so neither Ctrl-C nor the daemon's stop can end this process with the lock held.
 * shortcut: a CLI killed by SIGTERM or SIGHUP still leaves its lock; revisit when the CLI handles those.
 */
function locked<T>(shared: string, fn: (replace: (file: string) => void) => T): T {
  const lockFile = `${shared}.lock`;
  const until = Date.now() + LOCK_WAIT_MS;
  let fd: number | undefined;
  while (fd === undefined)
    try {
      fd = fs.openSync(lockFile, "wx");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (Date.now() >= until)
        throw new Error(
          `another git is using its index: if none is running, delete ${lockFile} and try again`,
          { cause: e },
        );
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  const { ino } = fs.fstatSync(fd);
  // The message above has people delete a lock, and another git may have taken it since.
  const ours = () => fs.statSync(lockFile, { throwIfNoEntry: false })?.ino === ino;
  try {
    return fn((file) => {
      if (!ours()) throw new Error("its lock was deleted meanwhile");
      fs.writeFileSync(fd, fs.readFileSync(file));
      fs.renameSync(lockFile, shared);
    });
  } finally {
    if (ours()) fs.rmSync(lockFile, { force: true });
    fs.closeSync(fd);
  }
}

/** The commit *rev* names, or "" when there is none, as on a branch with no commits. */
const commitAt = (ws: string, pin: RecordGit["pin"], rev: string) =>
  run(["git", "-C", ws, "rev-parse", "--verify", "--quiet", rev], {
    capture: true,
    pin,
    timeout: GIT_TIMEOUT_S,
  }).stdout.trim();

/** Git ran out of time, in a hook that runs before the commit is made or in one after it: nothing tells which. */
export class CommitUnsure extends Error {
  constructor(options?: ErrorOptions) {
    super(
      `git took over ${GIT_TIMEOUT_S} s and was stopped, so the commit may or may not have been made: check git log, and git status for old versions or deletions left staged`,
      options,
    );
  }
}

/**
 * Commits. One of the whole index on top of another commit than *base* would undo that commit, so it is taken back.
 * shortcut: the record repo's own commit hooks hold up this process, the daemon included; run them async if one is slow.
 */
function commitOnto(
  ws: string,
  pin: RecordGit["pin"],
  base: string,
  message: string,
  paths: string[],
): void {
  const only = paths.length ? ["--", ...paths] : [];
  let ours: string | undefined;
  try {
    // --allow-empty: a commit that finds no change prints a status, which runs git in each submodule (SW-1731).
    const args = ["commit", "--allow-empty", "-m", message, ...only];
    // From `[<branch> <commit>] <subject>`, not HEAD: a hook or another git may have committed on top by now.
    ours = /^\[.*? ([0-9a-f]+)\] /m.exec(checkedGit(ws, pin, args).stdout)?.[1];
  } catch (e) {
    if ((e as ProcError).code === "ETIMEDOUT") throw new CommitUnsure({ cause: e });
    throw new Error(gitError(e), { cause: e });
  }
  if (paths.length) return;
  // Not checked before the commit: a `git commit` with its editor open holds no lock, and can finish in between.
  const parent = commitAt(ws, pin, `${ours}^`);
  if (parent === base) return;
  try {
    // Git refuses when the branch is no longer at *ours*, and when *parent* is "".
    checkedGit(ws, pin, ["update-ref", "HEAD", parent, `${ours}`]);
  } catch (e) {
    throw new Error(
      `another commit was made meanwhile, and ${ours} may undo part of it: compare them in git log`,
      { cause: e },
    );
  }
  throw new Error("a commit was made in the workspace meanwhile: try again");
}

/**
 * {@link recordGit} on a private copy of the index (SW-1762): the workspace can add a submodule to its own one at
 * any time, and git would run there. The caller must `close` it.
 */
export function recordIndex(ws: string): RecordIndex | { why: string } | null {
  const own = recordGit(ws);
  if (!own || "why" in own) return own;
  const shared = path.join(own.pin["GIT_DIR"], "index");
  let tmp: string;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "record-index-"));
  } catch (e) {
    return { why: `cannot make a temporary folder: ${(e as Error).message}` };
  }
  const on = (file: string) => ({ ...own.pin, GIT_INDEX_FILE: path.join(tmp, file) });
  const pin = on("index");
  const close = () => fs.rmSync(tmp, { recursive: true, force: true });
  try {
    // Git moves HEAD, then the index, under one lock: without it the copy could miss a commit that HEAD has.
    const base = locked(shared, () => {
      copyIndex(shared, pin.GIT_INDEX_FILE);
      return commitAt(ws, pin, "HEAD");
    });
    const submodules = checkedGit(ws, pin, ["ls-files", "--stage", "-z"])
      .stdout.split("\0")
      .filter((entry) => entry.startsWith("160000 "));
    // Git would not match the name as Node reads it, so the skip below would skip nothing.
    if (submodules.some((entry) => entry.includes("\uFFFD"))) {
      close();
      return { why: "a submodule's path is not UTF-8" };
    }
    const before = indexEntries(ws, pin);
    const put = (replace: (file: string) => void) => {
      try {
        const merged = on("merged");
        copyIndex(shared, merged.GIT_INDEX_FILE);
        const changes = changesToKeep(before, indexEntries(ws, pin), indexEntries(ws, merged));
        if (!changes) return;
        checkedGit(ws, merged, ["update-index", "--index-info"], changes);
        replace(merged.GIT_INDEX_FILE);
      } catch (e) {
        throw new Error(`could not update its index: ${gitError(e)}`, { cause: e });
      }
    };
    return {
      pin,
      skip: submodules.map((entry) => `:(exclude,literal)${entry.slice(entry.indexOf("\t") + 1)}`),
      save: () => locked(shared, put),
      commit: (message, paths) =>
        locked(shared, (replace) => {
          commitOnto(ws, pin, base, message, paths);
          try {
            put(replace);
            return null;
          } catch (e) {
            return (e as Error).message;
          }
        }),
      close,
    };
  } catch (e) {
    close();
    return { why: `cannot read its index: ${gitError(e)}` };
  }
}
