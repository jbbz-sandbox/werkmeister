/**
 * Read single fields of a workspace's `workspace.yml` (or its legacy JSONC/JSON names).
 * A leaf of workspace_prompts.ts, which re-exports every name here: the harness hooks read
 * these, and importing workspace_prompts from there closed the jira → harness → … →
 * issue_tracker cycle that SW-188 hit as "Cannot access 'jira' before initialization" (SW-411).
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as YAML from "yaml";

import { dotDir, envVar } from "./config.js";
import { stageGrants } from "./strategies/icm_templates.js";

/** Strip `//` and `/* *\/` comments from JSONC text. Respects string literals. */
function stripJsoncComments(text: string): string {
  const out: string[] = [];
  let i = 0;
  const n = text.length;
  let inString = false;
  while (i < n) {
    const ch = text[i];
    if (inString) {
      out.push(ch);
      if (ch === "\\" && i + 1 < n) {
        out.push(text[i + 1]);
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out.push(ch);
      i += 1;
      continue;
    }
    if (ch === "/" && i + 1 < n) {
      const nxt = text[i + 1];
      if (nxt === "/") {
        i += 2;
        while (i < n && text[i] !== "\n") {
          i += 1;
        }
        continue;
      }
      if (nxt === "*") {
        i += 2;
        while (i + 1 < n && !(text[i] === "*" && text[i + 1] === "/")) {
          i += 1;
        }
        i += 2;
        continue;
      }
    }
    out.push(ch);
    i += 1;
  }
  return out.join("");
}

/**
 * Parse a workspace config file. Dispatches by extension: `.yaml`/`.yml` →
 * yaml parse; `.jsonc`/`.json` → JSONC-strip then JSON.parse.
 */
export function loadWorkspaceConfig(p: string): unknown {
  const text = fs.readFileSync(p, "utf8");
  const suffix = path.extname(p);
  if (suffix === ".yaml" || suffix === ".yml") {
    return YAML.parse(text);
  }
  return JSON.parse(stripJsoncComments(text));
}

/** A truthy flag value as it arrives from a CLI switch, an env var, YAML or a form. */
export function isTrue(value: unknown): boolean {
  return /^(true|1|yes|on)$/i.test(String(value ?? "").trim());
}

/**
 * The workspace's `autonomous` input. Reads the config itself rather than
 * through `loadConfigFile`, which logs — the same reason as `readContextStrategy`.
 */
export function readAutonomous(workspaceRoot: string): boolean {
  return isTrue(readWorkspaceField(workspaceRoot, "autonomous"));
}

/** SW-807: an ICM workspace's stage grants, for the whole run and either mode; none for another strategy. */
export function readGrants(workspaceRoot: string): string[] {
  if (String(readWorkspaceField(workspaceRoot, "context_strategy") ?? "").trim() !== "icm")
    return [];
  return stageGrants(String(readWorkspaceField(workspaceRoot, "work_type") ?? ""), workspaceRoot);
}

/** The workspace's `auto_stop` input (#231); unset follows `autonomous` (SW-39). */
export function readAutoStop(workspaceRoot: string): boolean {
  const value = readWorkspaceField(workspaceRoot, "auto_stop");
  return value === undefined || value === null || value === ""
    ? readAutonomous(workspaceRoot)
    : isTrue(value);
}

/** The workspace's `model` input, or null when unset or blank. */
export function readModel(workspaceRoot: string): string | null {
  const model = readWorkspaceField(workspaceRoot, "model");
  return typeof model === "string" && model.trim() ? model.trim() : null;
}

/** One key of the workspace's config, read without logging (`notes context` stdout is injected into the session); undefined when absent or unreadable. */
export function readWorkspaceField(workspaceRoot: string, field: string): unknown {
  const envOverride = envVar("WORKSPACE_CONFIG");
  const candidates = [
    ...(envOverride ? [expandUserPath(envOverride)] : []),
    ..._WORKSPACE_CONFIG_NAMES.map((name) => path.join(dotDir(workspaceRoot), name)),
  ];
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    try {
      return (loadWorkspaceConfig(p) as Record<string, unknown> | null)?.[field];
    } catch {
      return undefined;
    }
  }
  return undefined;
}

// Workspace config filenames in search-order precedence: preferred YAML first,
// then legacy JSONC/JSON kept readable for back-compat. workspace.yml is also
// the canonical write target (the rest are migrated to it on the next write).
export const _WORKSPACE_CONFIG_NAMES = [
  "workspace.yml",
  "workspace.yaml",
  "workspace.jsonc",
  "workspace.json",
] as const;

/** Expand a leading `~` (no cwd resolution). */
export function expandUserPath(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}
