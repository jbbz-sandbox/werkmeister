/**
 * Which workspace is this call about?
 *
 * Every workspace-scoped tool takes one optional `workspace` argument: a
 * workspace directory name (as `list-workspaces` reports it) or a feature name.
 * A container agent omits it — the server cannot see the client's cwd, so the
 * feature travels in `X-Werkmeister-Feature`, pinned by the workspace's own
 * generated `.mcp.json`.
 *
 * The directory name is tried first because it is what the UI and the pane hold
 * and it resolves before the workspace was ever brought up; a feature name goes
 * through the same `workspaceForFeature` every other consumer uses.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { workspaceForFeature } from "werkmeister-core/compose";
import { COMPOSE_FILE } from "werkmeister-core/compose_file";
import { workspacesRoot } from "werkmeister-core/config";
import { CLIENT_UI_HEADER, LAUNCHER_HEADER } from "werkmeister-core/daemon_client";
import { readEnvFile } from "werkmeister-core/env_file";
import { SandboxError } from "werkmeister-core/errors";
import type { Launcher } from "werkmeister-core/launcher";

/** Lower-cased: Node lower-cases incoming header names. */
export const FEATURE_HEADER = "x-werkmeister-feature";
/**
 * The workspace a per-workspace token is scoped to. Set only by the daemon's auth
 * middleware, which first deletes any value a client sent (SW-184).
 */
export const SCOPE_HEADER = "x-werkmeister-scope";

const first = (v: string | string[] | undefined): string | undefined =>
  (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

export const scopeOfHeaders = (headers: ReqHeaders): string | undefined =>
  first(headers?.[SCOPE_HEADER]);

export type ReqHeaders = Record<string, string | string[] | undefined> | undefined;

/** The session proxy's launcher (SW-344); undefined lets core read this process's env. */
export function launcherOf(headers: ReqHeaders): Launcher | undefined {
  const v = first(headers?.[LAUNCHER_HEADER]);
  return v === "vscode" || v === "terminal" ? v : undefined;
}

type Opened = { launcher: Launcher; attach?: string };

/** Where a session opened, for a tool's reply. */
export const openedIn = (o: Opened): string =>
  o.attach ? "tmux" : o.launcher === "vscode" ? "a VS Code terminal" : "Terminal";

/** How to reach a session that opened with no window. */
export const attachHint = (o: Opened): string => (o.attach ? ` Attach to it: ${o.attach}` : "");

/** The session client's UI mime types, as the proxy relayed them; undefined when not relayed. */
export function clientUiOf(headers: ReqHeaders): string[] | undefined {
  return first(headers?.[CLIENT_UI_HEADER])
    ?.split(",")
    .map((m) => m.trim());
}

export interface Workspace {
  /** Directory name under the workspaces root — the key the name-based core calls take. */
  name: string;
  dir: string;
  /** `FEATURE` from the workspace's `.env`; null before init-workspace wrote it. */
  feature: string | null;
}

/** The `workspace` argument, else the header, trimmed; a coded error when neither is set. */
export function workspaceId(explicit: string | undefined, headers: ReqHeaders): string {
  const id = explicit?.trim() || first(headers?.[FEATURE_HEADER]) || scopeOfHeaders(headers) || "";
  if (!id) {
    throw new SandboxError(
      "No workspace for this call. Pass a `workspace` argument, or set the " +
        "X-Werkmeister-Feature header on the MCP connection (the workspace's " +
        ".mcp.json does this for you).",
      "NO_WORKSPACE",
    );
  }
  return id;
}

function envFeature(dir: string): string | null {
  try {
    return readEnvFile(path.join(dir, ".env"))["FEATURE"] || null;
  } catch {
    return null;
  }
}

export function resolveWorkspace(explicit: string | undefined, headers: ReqHeaders): Workspace {
  const ws = resolveUnscoped(explicit, headers);
  const scope = scopeOfHeaders(headers);
  if (scope !== undefined && ws.name !== scope) {
    throw new SandboxError(
      `This token is scoped to workspace '${scope}'; it cannot act on '${ws.name}'.`,
      "SCOPE",
    );
  }
  return ws;
}

function resolveUnscoped(explicit: string | undefined, headers: ReqHeaders): Workspace {
  const id = workspaceId(explicit, headers);
  if (!/[/\\]|\.\./.test(id)) {
    const dir = path.join(workspacesRoot(), id);
    if (fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
      return { name: id, dir, feature: envFeature(dir) };
    }
  }
  const dir = workspaceForFeature(id);
  if (dir === null) {
    throw new SandboxError(
      `Could not resolve workspace '${id}' — no directory of that name under the ` +
        "workspaces root, no running containers carry it as a feature label, and no " +
        `workspace directory holds its ${COMPOSE_FILE}.`,
      "WORKSPACE",
    );
  }
  return { name: path.basename(dir), dir, feature: id };
}

/** The resolved workspace's feature, or a coded error when it has none yet. */
export function resolveFeature(
  explicit: string | undefined,
  headers: ReqHeaders,
): Workspace & { feature: string } {
  const ws = resolveWorkspace(explicit, headers);
  if (ws.feature === null) {
    throw new SandboxError(
      `Workspace '${ws.name}' has no FEATURE in its .env — run init-workspace there first.`,
      "WORKSPACE",
    );
  }
  return { ...ws, feature: ws.feature };
}
