/** A workspace's branch and pull requests, under the `_meta` keys AHP clients read (SW-1645). */

import * as fs from "node:fs";
import * as path from "node:path";
import { lifecycleOf } from "werkmeister-core";
import { workspacesRoot } from "werkmeister-core/config";

const MAX_BYTES = 4096;
const MAX_URLS = 10;
const MERGED = ["merged", "shipped"];

/** A small regular file's text. A container can write these files, and a read of a named pipe would hang the daemon. */
function readSmall(file: string): string {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error("not a small regular file");
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function branchOf(dir: string): string | undefined {
  try {
    let git = path.join(dir, ".git");
    if (!fs.statSync(git).isDirectory()) {
      const link = /^gitdir: (.+)$/m.exec(readSmall(git));
      if (!link) return undefined;
      // A worktree's gitdir is outside the workspace by design, so only a branch ref is taken from it.
      git = path.resolve(dir, link[1].trim());
    }
    return /^ref: refs\/heads\/(\S+)\s*$/.exec(readSmall(path.join(git, "HEAD")))?.[1];
  } catch {
    return undefined;
  }
}

/** The workspace's folder, or null: *name* comes from a posted entry, so it may be any string. */
function workspaceDir(name: string): string | null {
  if (!name || name === "." || name === ".." || name !== path.basename(name)) return null;
  try {
    const root = fs.realpathSync(workspacesRoot());
    const dir = fs.realpathSync(path.join(root, name));
    return path.dirname(dir) === root ? dir : null;
  } catch {
    return null;
  }
}

function pullRequestsOf(dir: string): Record<string, unknown> | undefined {
  try {
    const prs = lifecycleOf(dir).prs.filter((p) => p.url?.startsWith("https://"));
    if (!prs.length) return undefined;
    const isOpen = (p: { status: string }) => p.status === "open";
    return {
      pullRequestUrls: [...prs.filter(isOpen), ...prs.filter((p) => !isOpen(p))]
        .slice(0, MAX_URLS)
        .map((p) => p.url),
      pullRequestState: prs.some(isOpen)
        ? "open"
        : prs.some((p) => MERGED.includes(p.status))
          ? "merged"
          : "closed",
    };
  } catch {
    return undefined;
  }
}

/** Only the keys it has a value for; never throws. */
export function metaOf(workspace: string): Record<string, unknown> {
  const dir = workspaceDir(workspace);
  if (!dir) return {};
  const branchName = branchOf(dir);
  const github = pullRequestsOf(dir);
  return { ...(branchName && { git: { branchName } }), ...(github && { github }) };
}
