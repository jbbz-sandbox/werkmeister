/**
 * Which harness reads a workspace, and where (proposal § 4.3, SW-188). Chosen per
 * workspace by `harness:` in workspace.yml, like `context_strategy`; the writers
 * of the context layer ask `harnessLayoutFor`, and a workspace's sessions `harnessFor`;
 * neither caller names a harness.
 */
import * as fs from "node:fs";

import { load } from "../config.js";
import { WorkspaceError } from "../errors.js";
import { success, warn } from "../reporter.js";
import { claudeProbe, writeClaudeProbe } from "../temp_home.js";
import { readWorkspaceField } from "../workspace_fields.js";
import { claudeAdapter } from "./claude/index.js";
import { claudeResumeCommand } from "./claude/session.js";
import { codexAdapter } from "./codex/adapter.js";
import { codexLayout } from "./codex/index.js";
import { cursorAdapter } from "./cursor/adapter.js";
import { cursorLayout } from "./cursor/index.js";
import { mcpLayout } from "./mcp/index.js";
import { opencodeAdapter } from "./opencode/index.js";
import { opencodeLayout } from "./opencode/layout.js";
import { isReconcileDir } from "./sessions.js";
import {
  HARNESS_IDS,
  type HarnessAdapter,
  type HarnessId,
  type HarnessLayout,
  machineHarnessProblem,
  parseHarnessId,
} from "./types.js";

export const claudeLayout: HarnessLayout = {
  id: "claude",
  instructionsFile: "AGENTS.md",
  importStub: "CLAUDE.md",
  skillsDir: ".claude/skills",
  hooks: { available: true },
  agents: true,
  questionTool: "AskUserQuestion",
  permissionProbe: true,
  devcontainer: true,
  settingsFile: ".claude/settings.json",
  notice: () => "",
};

const REGISTRY: Record<HarnessId, HarnessLayout> = {
  claude: claudeLayout,
  mcp: mcpLayout,
  codex: codexLayout,
  opencode: opencodeLayout,
  cursor: cursorLayout,
};

export function harnessLayoutById(id: HarnessId): HarnessLayout {
  return REGISTRY[id];
}

export { parseHarnessId };

/**
 * Says where the agent harness of a workspace (Claude Code, Codex, OpenCode, Cursor or a generic
 * MCP client) reads werkmeister's context from. The harness is the `harness:` field of
 * the workspace's `workspace.yml`; a missing or blank field means Claude Code. Runs
 * in-process.
 *
 * @param workspaceRoot - The workspace folder.
 * @returns The harness's {@link HarnessLayout}.
 * @throws {@link SandboxError} (code `UNKNOWN_HARNESS`) when `harness:` names no known harness.
 *
 * @example
 * ```ts
 * import { harnessLayoutFor, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const layout = harnessLayoutFor(await resolveWorkspaceDir("my-workspace"));
 * console.log(`${layout.id} reads ${layout.instructionsFile} and skills from ${layout.skillsDir}`);
 * ```
 */
export function harnessLayoutFor(workspaceRoot: string): HarnessLayout {
  return REGISTRY[parseHarnessId(readWorkspaceField(workspaceRoot, "harness"))];
}

// A generic MCP harness has no session store werkmeister reads; it keeps Claude's (idle) readers.
const ADAPTERS: Record<HarnessId, HarnessAdapter> = {
  claude: claudeAdapter,
  mcp: claudeAdapter,
  codex: codexAdapter,
  opencode: opencodeAdapter,
  cursor: cursorAdapter,
};

/**
 * The machine's default adapter, for callers with no workspace (refine, the issue form, distill,
 * PR reconcile, `detect --assist`): `harness:` in ~/.werkmeister/config.yaml, else Claude Code.
 * An unknown value warns and reads as claude: `fetchIssueFormData` promises never to throw.
 * Read on every call, so a running daemon follows an edit.
 */
export function harness(): HarnessAdapter {
  const cfg = load();
  const problem = machineHarnessProblem(cfg);
  if (problem) warn(`${problem} (~/.werkmeister/config.yaml); using claude`);
  return ADAPTERS[problem ? HARNESS_IDS[0] : parseHarnessId(cfg.harness)];
}

/** The `harness:` of *workspaceRoot*; an unknown value reads as claude, so one bad workspace.yml can't fail the status sweep. */
export function harnessIdOf(workspaceRoot: string): HarnessId {
  try {
    return parseHarnessId(readWorkspaceField(workspaceRoot, "harness"));
  } catch {
    return HARNESS_IDS[0];
  }
}

/** The session adapter of the harness that reads *workspaceRoot*; a PR-reconcile dir has no workspace.yml and follows the machine's default. */
export function harnessFor(workspaceRoot: string): HarnessAdapter {
  // shortcut: a reconcile chat started under the old default looks empty after the default changes; record the harness per dir if that bites.
  if (isReconcileDir(workspaceRoot)) {
    const adapter = harness();
    if (adapter === claudeAdapter)
      return {
        ...adapter,
        resumeCommand: (sessionId, model, prompt, opts) =>
          claudeResumeCommand(sessionId, model, prompt, { ...opts, reconcile: true }),
      };
    // SECURITY: the chat holds third-party PR text. An interactive Codex can't leave out the user's
    // config and its MCP servers, and OpenCode and Cursor have no reconcile limits at all.
    const resumeCommand = () => {
      throw new WorkspaceError(
        `A PR-reconcile chat can't be opened in a terminal on ${adapter.id}.`,
      );
    };
    return { ...adapter, resumeCommand };
  }
  return ADAPTERS[harnessIdOf(workspaceRoot)];
}

/** True when the workspace takes Claude Code hooks. Pure: writes and prints nothing (SW-538). */
export function hooksAvailable(workspaceRoot: string): boolean {
  return harnessLayoutFor(workspaceRoot).hooks.available === true;
}

/** True when claude-probe can test the workspace's permission rules (SW-1560). An unknown harness reads as claude. */
export function hasPermissionProbe(workspaceRoot: string): boolean {
  return REGISTRY[harnessIdOf(workspaceRoot)].permissionProbe === true;
}

/** Write claude-probe where the harness can use it, else remove a stale copy; returns its path when written. */
export function writePermissionProbe(workspaceRoot: string): string | null {
  if (hasPermissionProbe(workspaceRoot)) return writeClaudeProbe(workspaceRoot);
  fs.rmSync(claudeProbe(workspaceRoot), { force: true });
  return null;
}

/**
 * For the hook writers (init, refresh): writes a harness's own hook files and says what does
 * not run, never silently. True when the caller should write the Claude-shaped hooks itself.
 */
export function writeHarnessHooks(workspaceRoot: string): boolean {
  const { id, hooks } = harnessLayoutFor(workspaceRoot);
  if (hooks.available === true) return true;
  if (hooks.available === "own") {
    success(`Wrote ${hooks.write(workspaceRoot)}`);
    warn(`hooks: partial on ${id} (${hooks.missing} do not run)`);
  } else warn(`hooks: unavailable on ${id} (${hooks.reason})`);
  return false;
}
