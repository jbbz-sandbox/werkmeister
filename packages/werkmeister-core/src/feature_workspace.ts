/**
 * Which workspace a feature belongs to. Its own module so slots.ts can ask without
 * importing compose.ts, which reads slots (SW-411); compose.ts re-exports it.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { findWorkspaceCompose } from "./compose_file.js";
import { resolveWorkspace } from "./config.js";
import { LABEL_FEATURE, LEGACY_LABEL_FEATURE } from "./labels.js";
import { ProcError, run } from "./proc.js";

export const COMPOSE_TIMEOUT_S = 300;

/** Return the workspace path for *feature*, or `null` if unresolvable. */
export function workspaceForFeature(feature: string): string | null {
  const labelWorkspace = workspaceFromContainerLabel(feature);
  if (labelWorkspace !== null && findWorkspaceCompose(labelWorkspace) !== null) {
    return labelWorkspace;
  }
  let fallback: string;
  try {
    fallback = resolveWorkspace(feature);
  } catch {
    return labelWorkspace;
  }
  // resolveWorkspace answers "the workspace cwd is in", not "this feature's" —
  // without the ownership check any feature resolves to the enclosing one (#101).
  if (findWorkspaceCompose(fallback) !== null && envNamesFeature(fallback, feature)) {
    return fallback;
  }
  return labelWorkspace;
}

/** True when *workspace*'s generated `.env` declares `FEATURE=` or `WERKMEISTER_FEATURE=` *feature*. */
function envNamesFeature(workspace: string, feature: string): boolean {
  let text: string;
  try {
    text = fs.readFileSync(path.join(workspace, ".env"), "utf8");
  } catch {
    return false;
  }
  return text.split("\n").some((line) => {
    const m = /^\s*(?:WERKMEISTER_)?FEATURE=(.*)$/.exec(line);
    return m !== null && m[1].trim() === feature;
  });
}

/**
 * Read the workspace path from a running container's compose label.
 *
 * docker compose stamps `com.docker.compose.project.working_dir` on every
 * container it creates, recording the directory the compose file was run
 * from. That directory is the feature's workspace.
 */
function workspaceFromContainerLabel(feature: string): string | null {
  for (const label of [LABEL_FEATURE, LEGACY_LABEL_FEATURE]) {
    let result;
    try {
      result = run(
        [
          "docker",
          "ps",
          "-a",
          "--filter",
          `label=${label}=${feature}`,
          "--format",
          '{{.Label "com.docker.compose.project.working_dir"}}',
        ],
        // A lookup starved on a loaded host must not read as "no workspace" (SW-299, as SW-257).
        { capture: true, timeout: COMPOSE_TIMEOUT_S },
      );
    } catch (err) {
      if (err instanceof ProcError) {
        return null; // missing docker binary, OS error, or timeout
      }
      throw err;
    }
    if (result.status !== 0) {
      return null;
    }
    const found = result.stdout
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean);
    if (found) {
      return found;
    }
  }
  return null;
}
