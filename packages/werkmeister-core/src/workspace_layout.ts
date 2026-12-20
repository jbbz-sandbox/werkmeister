/**
 * Where a workspace's repo worktrees live. A workspace with a `code/` directory
 * keeps them in `code/<repo>`; an older one keeps them at `<ws>/<repo>`. The
 * choice is per workspace, so it never has repos in both places.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export const REPOS_DIR = "code";

/** `<ws>/code` is a directory (symlinks followed) and not itself a repo (an old workspace's repo named `code`). */
export function usesCodeDir(ws: string): boolean {
  return (
    isDirFollowingLinks(path.join(ws, REPOS_DIR)) &&
    !fs.existsSync(path.join(ws, REPOS_DIR, ".git"))
  );
}

/** Absolute path of *repo*'s worktree. Does not check that it exists. */
export function repoDir(ws: string, repo: string): string {
  return path.join(ws, usesCodeDir(ws) ? REPOS_DIR : "", repo);
}

/** Workspace-relative path of *repo*'s worktree, POSIX separators. */
export function repoRel(ws: string, repo: string): string {
  return usesCodeDir(ws) ? `${REPOS_DIR}/${repo}` : repo;
}

/**
 * Child directories of the workspace's repo folder that are git repos/worktrees.
 *
 * The one owner of this rule — `discoverRepos` builds on it so init and icm
 * check never disagree (#110). Dot dirs (`.werkmeister/`, `.claude/`) are tool
 * dirs, never repos; symlinked dirs count. Worktrees carry a `.git` file,
 * standalone clones a `.git` dir — `existsSync` covers both. Not `rev-parse`:
 * it succeeds in any plain subdir of a git-tracked workspace root (#96). Never
 * throws: an unreadable workspace yields no repos.
 */
export function repoDirs(ws: string): string[] {
  const root = usesCodeDir(ws) ? path.join(ws, REPOS_DIR) : ws;
  try {
    return fs
      .readdirSync(root)
      .filter((name) => !name.startsWith("."))
      .map((name) => path.join(root, name))
      .filter((p) => isDirFollowingLinks(p) && fs.existsSync(path.join(p, ".git")))
      .sort();
  } catch {
    return [];
  }
}

function isDirFollowingLinks(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
