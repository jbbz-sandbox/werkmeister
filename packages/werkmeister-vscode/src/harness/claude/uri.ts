/**
 * Parse `vscode://jbbz.werkmeister-vscode/<claude|reconcile>?…` (SW-195), the
 * URI werkmeister-core's `launcher.ts` builds, and `/focus?workspace=…` (SW-496). No `vscode` import, so `node --test`
 * covers it. A URI is untrusted input (any app or page can open one): only a
 * workspace *name* and a reconcile *slug* are accepted, never a path or a command.
 * The Remote Control name is the matched workspace's, never the query's (SW-499).
 */

/**
 * A session terminal's tab (SW-864): `SW-864 · vscode-ui-revamp` from `sw-864-vscode-ui-revamp`,
 * so tab and card share the issue key. A name with no `<key>-<n>-` prefix stays as it is.
 */
export function sessionTabName(workspace: string): string {
  const m = workspace.match(/^([a-z][a-z0-9]*)-(\d+)-(.+)$/i);
  return m ? `${m[1].toUpperCase()}-${m[2]} · ${m[3]}` : workspace;
}

/**
 * The workspace's session terminal in this window by its name, or undefined. An exited one doesn't
 * count, so Continue opens a new one (SW-693), nor does an *idle* one, whose session exited to its
 * shell (SW-496). The second name is the one tabs had before SW-864.
 */
export function liveSessionTerminal<T extends { name: string; exitStatus: unknown }>(
  terminals: readonly T[],
  workspace: string,
  harness: string,
  idle: (terminal: T) => boolean,
): T | undefined {
  const names = [sessionTabName(workspace), `${harness} ${workspace}`];
  return terminals.find((t) => t.exitStatus === undefined && names.includes(t.name) && !idle(t));
}

/** POSIX single-quote escaping — the integrated terminal is a shell, not execFile. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export type Launch =
  | { kind: "claude"; workspace: string; command: string }
  | { kind: "focus"; workspace: string }
  | { kind: "reconcile"; slug: string };

const SESSION_RE = /^[\w-]+$/;
// `<repo>-<number>`, as core's launchPrReconcile names the dir.
const SLUG_RE = /^[\w.-]+-\d+$/;

export type SessionMode = "new" | "continue" | "resume";

/**
 * Builds the terminal command for the workspace's harness: core's `HarnessAdapter.resumeCommand`
 * without the model, passed in so this file stays free of werkmeister-core for its tests (SW-1465).
 */
export type SessionCommand = (
  sessionId: string | null,
  prompt: string | undefined,
  opts: { last?: boolean; remoteControl?: string },
) => string;

/**
 * *command* is the workspace's harness, looked up by the caller (the URI path stays `/claude` for every harness).
 * *matchedName* is the name of the workspace the caller found for the query, if any.
 */
export function parseLaunchUri(
  uriPath: string,
  query: string,
  command: SessionCommand,
  matchedName?: string,
): Launch {
  const q = new URLSearchParams(query);
  if (uriPath === "/reconcile") {
    const slug = q.get("slug") ?? "";
    if (!SLUG_RE.test(slug)) throw new Error(`Bad reconcile slug: ${JSON.stringify(slug)}`);
    return { kind: "reconcile", slug };
  }
  if (uriPath !== "/claude" && uriPath !== "/focus")
    throw new Error(`Unknown werkmeister URI path: ${uriPath}`);
  const workspace = q.get("workspace") ?? "";
  if (!workspace) throw new Error("Missing workspace name");
  if (uriPath === "/focus") return { kind: "focus", workspace };
  const mode = q.get("mode");
  const session = q.get("session") ?? "";
  if (mode !== "new" && mode !== "continue" && mode !== "resume")
    throw new Error(`Unknown mode: ${JSON.stringify(mode)}`);
  if (mode === "resume" && !SESSION_RE.test(session))
    throw new Error(`Bad session id: ${JSON.stringify(session)}`);
  const opts: { last?: boolean; remoteControl?: string } = { last: mode === "continue" };
  const rc = q.get("remote_control");
  if (rc !== null) {
    if (rc !== "1") throw new Error(`Bad remote_control: ${JSON.stringify(rc)}`);
    if (!matchedName) throw new Error("remote_control needs an existing workspace");
    opts.remoteControl = matchedName;
  }
  const sessionId = mode === "resume" ? session : null;
  return {
    kind: "claude",
    workspace,
    command: command(sessionId, q.get("prompt") || undefined, opts),
  };
}
