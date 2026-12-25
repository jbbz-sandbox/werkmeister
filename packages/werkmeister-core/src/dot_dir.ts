/**
 * The tool's dot-directory under `~` or a workspace root. Kept dependency-free so
 * the hook fast paths (gate.ts, pr_guard.ts) can import it without pulling in
 * config.ts's yaml chain. `werkmeister machine migrate` moves a pre-rename `.sandbox`. // name-check: ignore
 */

import * as fs from "node:fs";
import * as path from "node:path";

export const DOT_DIR = ".werkmeister";

export function dotDir(parent: string): string {
  return path.join(parent, DOT_DIR);
}

/**
 * The workspace root: nearest ancestor holding `.werkmeister/workspace.yml`. Not
 * gate.ts's `findWorkspaceRoot` — a code worktree has its own `.werkmeister/`
 * (the repo's registry fragment), so a walk to any `.werkmeister/` stops too early.
 */
export function findRecordRoot(start: string): string | null {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dotDir(dir), "workspace.yml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The workspace's `.werkmeister/logs/`: every log werkmeister writes for it, apart from its state (SW-1091). */
export function logsDir(workspaceRoot: string): string {
  return path.join(dotDir(workspaceRoot), "logs");
}
