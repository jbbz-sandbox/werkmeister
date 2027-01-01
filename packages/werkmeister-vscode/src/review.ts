/**
 * SW-1642: a workspace's branch, commit by commit and file by file, read from local git alone.
 *
 * Free of any `vscode` import, like cards.ts, so it runs under `node --test`.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { promisify } from "node:util";
import { childEnv } from "werkmeister-core";
import { originBase, readPrFiles } from "werkmeister-core/pr_lifecycle";
import { listRepoWorktrees } from "werkmeister-core/worktrees";

export interface ReviewRepo {
  kind: "repo";
  repo: string;
  dir: string;
  commits: ReviewCommit[];
  /** Why git could not list this repo's commits. */
  error?: string;
}

export interface ReviewCommit {
  kind: "commit";
  repo: ReviewRepo;
  sha: string;
  subject: string;
  message: string;
  files: ReviewFile[];
}

export interface ReviewFile {
  kind: "file";
  commit: ReviewCommit;
  path: string;
  /** Differs from `path` on a rename. */
  oldPath: string;
  /** Git's letter: A, M, D, R or T. */
  status: string;
  /** Blob ids; all zeros where the file does not exist on that side. */
  before: string;
  after: string;
  /** Git's file mode on each side. */
  modes: { before: string; after: string };
  /** Names the repo and the change, not the commit, so a tick outlives a rebase that leaves the file alone. */
  changeId: string;
}

/**
 * No shell: a path or branch name is only ever an argument. No lazy fetch: this runs without a click, and a
 * planted partial-clone config would make the fetch run its command.
 */
async function git(dir: string, args: string[]): Promise<Buffer> {
  const { stdout } = await promisify(execFile)("git", ["-C", dir, ...args], {
    encoding: "buffer",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...childEnv(), GIT_NO_LAZY_FETCH: "1" },
  });
  return stdout;
}

/** Reads `git log --raw -z --format=%x01%H%x00%B%x00`; -z keeps any file name whole. */
function parseLog(out: string, repo: ReviewRepo): ReviewCommit[] {
  const tokens = out.split("\0");
  const commits: ReviewCommit[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i].trimStart();
    if (token.startsWith("\x01")) {
      const message = tokens[++i].trim();
      const subject = message.split("\n")[0];
      commits.push({ kind: "commit", repo, sha: token.slice(1), subject, message, files: [] });
    } else if (token.startsWith(":")) {
      const [beforeMode, afterMode, before, after, status] = token.slice(1).split(" ");
      const oldPath = tokens[++i];
      const path = /^[RC]/.test(status) ? tokens[++i] : oldPath;
      const commit = commits[commits.length - 1];
      const changeId = `${repo.repo}\0${token} ${oldPath}\0${path}`;
      commit.files.push({
        kind: "file",
        commit,
        path,
        oldPath,
        status: status[0],
        before,
        after,
        modes: { before: beforeMode, after: afterMode },
        changeId,
      });
    }
  }
  return commits;
}

/** The commits HEAD has and the PR's base lacks, oldest first; a repo git can't read carries the reason. */
export async function loadReview(workspace: string): Promise<ReviewRepo[]> {
  return Promise.all(
    (await listRepoWorktrees(workspace)).map(async ({ repo, dir }) => {
      const r: ReviewRepo = { kind: "repo", repo, dir, commits: [] };
      try {
        const base = readPrFiles(workspace).find((f) => f.dir === repo)?.fm.base;
        const range = `${base ? `origin/${base}` : await originBase(dir)}..HEAD`;
        const log = ["log", "--reverse", "--no-merges", "--raw", "-z", "--no-abbrev", "-M"];
        const plain = ["--no-color", "--no-show-signature", "--format=%x01%H%x00%B%x00"];
        r.commits = parseLog((await git(dir, [...log, ...plain, range, "--"])).toString(), r);
      } catch (e) {
        r.error = String((e as { stderr?: Buffer }).stderr ?? "").trim() || (e as Error).message;
      }
      return r;
    }),
  );
}

/** What git last said about each workspace's branch, read again only when the branch moved. */
export class BranchReviews {
  readonly repos = new Map<string, ReviewRepo[]>();
  /** Each worktree's `logs/HEAD`, which git appends to on every commit, amend, reset and rebase. */
  private readonly logs = new Map<string, string>();
  /** Per workspace, its worktrees and their logs' size and time at the last read. */
  private readonly stamps = new Map<string, string>();
  private checking = false;
  /** *all* was asked for during a check, so the next one does it. */
  private missedAll = false;

  async read(workspace: string): Promise<void> {
    this.repos.set(workspace, await loadReview(workspace));
  }

  /**
   * Reads the workspaces whose branch moved since the last check, or every one with *all*, and drops
   * those neither listed nor on disk. Returns whether anything was read or dropped.
   */
  async check(workspaces: string[], all = false): Promise<boolean> {
    if (this.checking) {
      this.missedAll ||= all;
      return false;
    }
    this.checking = true;
    const every = all || this.missedAll;
    this.missedAll = false;
    let changed = false;
    try {
      // The list can be older than a workspace whose review is open, so its folder has to be gone too.
      const dropped = (w: string) => !workspaces.includes(w) && !existsSync(w);
      for (const gone of [...this.repos.keys()].filter(dropped)) {
        this.repos.delete(gone);
        this.stamps.delete(gone);
        changed = true;
      }
      for (const workspace of workspaces) {
        // Taken before the read, so a commit made in between is caught next time.
        const stamp = await this.stamp(workspace);
        if (!every && stamp === this.stamps.get(workspace)) continue;
        await this.read(workspace);
        this.stamps.set(workspace, stamp);
        changed = true;
      }
      return changed;
    } finally {
      this.checking = false;
    }
  }

  private async stamp(workspace: string): Promise<string> {
    const worktrees = await listRepoWorktrees(workspace);
    const each = worktrees.map(async ({ dir }) => `${dir}\0${await this.logStamp(dir)}`);
    return (await Promise.all(each)).join("\0");
  }

  // shortcut: a repo with reflogs turned off is read only when the view is shown or its review opens;
  // compare `git rev-parse HEAD` too if anyone turns them off.
  private async logStamp(dir: string): Promise<string> {
    try {
      const ask = ["rev-parse", "--path-format=absolute", "--git-path", "logs/HEAD"];
      const log = this.logs.get(dir) ?? (await git(dir, ask)).toString().trimEnd();
      const { size, mtimeMs } = await stat(log);
      this.logs.set(dir, log);
      return `${size} ${mtimeMs}`;
    } catch {
      this.logs.delete(dir);
      return "";
    }
  }
}

export const filesOf = (repos: ReviewRepo[]): ReviewFile[] =>
  repos.flatMap((r) => r.commits.flatMap((c) => c.files));

/** Commits to look at, or the reason git could not list them. */
export const hasReview = (repos: ReviewRepo[] = []): boolean =>
  repos.some((r) => r.error || r.commits.length);

/** Names a row on the card. Not an index: the list can change between a draw and a click. */
export const rowKey = (node: ReviewCommit | ReviewFile): string =>
  node.kind === "commit" ? `${node.repo.repo}/${node.sha}` : `${rowKey(node.commit)}/${node.path}`;

/** The theme colour of a file's letter. */
export function statusColor(status: string): string {
  const kind = { A: "added", D: "deleted", R: "renamed" }[status] ?? "modified";
  return `gitDecoration.${kind}ResourceForeground`;
}

/** `SW-1310`, else the short commit id. */
export const commitLabel = (c: ReviewCommit): string =>
  /^[A-Z][A-Z0-9]*-\d+/.exec(c.subject)?.[0] ?? c.sha.slice(0, 8);

/**
 * One side of a diff. *dir* and *oid* come from an editor address, which a restored tab or another
 * extension can write, so both are checked before git runs.
 */
export async function readBlob(
  root: string,
  dir: unknown,
  oid: unknown,
  mode?: unknown,
): Promise<Buffer> {
  if (typeof oid !== "string" || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(oid))
    throw new Error("not a git object id");
  if (typeof dir !== "string" || !resolve(dir).startsWith(resolve(root) + sep))
    throw new Error("not a folder in the workspaces root");
  if (/^0+$/.test(oid)) return Buffer.alloc(0);
  // A submodule: the id is a commit of that repo, so there is no blob here to read.
  if (mode === "160000") return Buffer.from(`Subproject commit ${oid}\n`);
  return git(dir, ["cat-file", "blob", oid]);
}

/** The part of `vscode.Memento` the ticks use. */
export interface TickStore {
  keys(): readonly string[];
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

const TICKS = "sandbox.reviewed:";

export const ticksOf = (store: TickStore, workspace: string): Set<string> =>
  new Set(store.get<string[]>(TICKS + workspace));

// shortcut: two windows on one workspace keep the last write; merge on write if that ever loses a tick.
export async function setTicks(
  store: TickStore,
  workspace: string,
  files: ReviewFile[],
  on: boolean,
): Promise<void> {
  const ticks = ticksOf(store, workspace);
  for (const f of files) {
    if (on) ticks.add(f.changeId);
    else ticks.delete(f.changeId);
  }
  await store.update(TICKS + workspace, ticks.size ? [...ticks] : undefined);
}

/** Only for workspaces that are gone: mid-rebase a live one lists few commits, and its ticks must stay. */
export async function dropGoneTicks(store: TickStore): Promise<void> {
  for (const key of store.keys())
    if (key.startsWith(TICKS) && !existsSync(key.slice(TICKS.length)))
      await store.update(key, undefined);
}
