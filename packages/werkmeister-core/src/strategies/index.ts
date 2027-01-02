/**
 * The strategy registry. The only importer of `jit.ts` / `icm.ts`: every
 * dispatch site asks `strategyFor(workspaceRoot)` and never names a strategy.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { SandboxError } from "../errors.js";
import { run as procRun } from "../proc.js";
import { type RecordIndex, recordIndex } from "../record_git.js";
import { success, warn } from "../reporter.js";
import { readWorkspaceField } from "../workspace_prompts.js";
import { icm } from "./icm.js";
import { jit } from "./jit.js";
import type { ContextStrategy, StrategyId } from "./types.js";
import { STRATEGY_IDS } from "./types.js";

export { exportWorkflow } from "./icm.js";
export { TEMPLATE_CHANGED } from "./icm_external.js";
export type { ContextStrategy, DecisionSource, InitContext, StrategyId } from "./types.js";
export { STRATEGY_IDS } from "./types.js";

const REGISTRY: Record<StrategyId, ContextStrategy> = { jit, icm };

export function strategyById(id: StrategyId): ContextStrategy {
  return REGISTRY[id];
}

/** Absent or blank → jit. Anything else must name a registered strategy. */
export function parseStrategyId(value: unknown): StrategyId {
  const id = value === undefined || value === null ? "" : String(value).trim();
  if (!id) return "jit";
  if ((STRATEGY_IDS as readonly string[]).includes(id)) return id as StrategyId;
  throw new SandboxError(
    `Unknown context_strategy '${id}' in workspace.yml — expected one of: ${STRATEGY_IDS.join(", ")}`,
    "UNKNOWN_CONTEXT_STRATEGY",
  );
}

/** The workspace's `context_strategy`; absent, blank or unreadable reads as jit. */
export function readContextStrategy(workspaceRoot: string): StrategyId {
  return parseStrategyId(readWorkspaceField(workspaceRoot, "context_strategy"));
}

/**
 * Returns the context strategy that owns a workspace's context layer, chosen
 * by `context_strategy` in its `.werkmeister/workspace.yml`. Runs in-process
 * and only reads that file.
 *
 * @param workspaceRoot - The workspace folder, e.g. from {@link resolveWorkspaceDir}.
 * @returns The workspace's {@link ContextStrategy}. A missing, blank or
 *   unreadable `context_strategy` gives the `jit` strategy.
 * @throws {@link SandboxError} with code `UNKNOWN_CONTEXT_STRATEGY` when
 *   `context_strategy` names a strategy that doesn't exist.
 *
 * @example
 * ```ts
 * import { resolveWorkspaceDir, strategyFor } from "werkmeister-core/sdk";
 *
 * const dir = await resolveWorkspaceDir("my-workspace");
 * const strategy = strategyFor(dir);
 * console.log(`${strategy.id}: ${strategy.check(dir).length} stale item(s)`);
 * ```
 */
export function strategyFor(workspaceRoot: string): ContextStrategy {
  return REGISTRY[readContextStrategy(workspaceRoot)];
}

/** Expand `ownedPaths` against the workspace; a trailing `*` is a name-prefix glob. */
function expandOwned(root: string, patterns: string[]): string[] {
  const out: string[] = [];
  for (const pattern of patterns) {
    if (!pattern.endsWith("*")) {
      if (fs.existsSync(path.join(root, pattern))) out.push(pattern);
      continue;
    }
    const dir = path.dirname(pattern);
    const prefix = path.basename(pattern).slice(0, -1);
    let names: string[];
    try {
      names = fs.readdirSync(path.join(root, dir)).sort();
    } catch {
      continue;
    }
    for (const name of names) if (name.startsWith(prefix)) out.push(path.join(dir, name));
  }
  return out;
}

/** What *from* left behind that *to* does not also own. */
export function leftoverPaths(root: string, from: ContextStrategy, to: ContextStrategy): string[] {
  const keep = new Set(expandOwned(root, to.ownedPaths()));
  return expandOwned(root, from.ownedPaths()).filter((p) => !keep.has(p));
}

// Tracked and clean is the only state git can put back, so it is the only
// state --prune-context deletes. Untracked, ignored, modified and non-git
// paths are kept.
function restorable(root: string, rel: string, pin: RecordIndex["pin"]): boolean {
  const git = (...args: string[]) =>
    procRun(["git", "-C", root, ...args, "--", rel], { capture: true, pin });
  const tracked = git("ls-files", "--stage");
  // Git can't put a submodule's files back, and a status would run git in it, with a config the workspace writes.
  if (tracked.status !== 0 || !tracked.stdout || /^160000 /m.test(tracked.stdout)) return false;
  const status = git("status", "--porcelain", "--ignored", "--untracked-files=all");
  return status.status === 0 && !status.stdout.trim();
}

/** docs/superpowers/specs/2026-09-27-context-strategy-interface.md at 66703fc §3.6: warn about the old layer, or prune it. */
export function reportLeftovers(
  root: string,
  from: ContextStrategy,
  to: ContextStrategy,
  prune: boolean,
): void {
  const left = leftoverPaths(root, from, to);
  if (!left.length) return;
  if (!prune) {
    warn(
      `${from.id} layer still present: ${left.join(", ")}; remove by hand or run ` +
        "`werkmeister workspace init --prune-context`",
    );
    return;
  }
  const record = recordIndex(root);
  if (!record || "why" in record) {
    warn(`Kept ${left.join(", ")}: ${record?.why ?? "not in a git repository"}`);
    return;
  }
  try {
    for (const rel of left) {
      if (restorable(root, rel, record.pin)) {
        fs.rmSync(path.join(root, rel), { recursive: true, force: true });
        success(`Pruned ${rel}`);
      } else {
        warn(`Kept ${rel}: untracked, ignored or modified — git could not restore it`);
      }
    }
  } finally {
    record.close();
  }
}
