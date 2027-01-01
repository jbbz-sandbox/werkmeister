/**
 * Driving a Codex session (SW-384): one headless `codex exec` turn per `claude-send`
 * through the shared runner, the workspace list's agent signal and the terminal
 * resume command.
 */
import { shellQuote } from "../../tool_bins.js";
import { isReconcileDir, processOpenIn, signalFrom } from "../sessions.js";
import { runTurn } from "../turn.js";
import type { ResumeOptions, SessionSignal, TurnOptions, TurnResult } from "../types.js";
import { ISOLATED, resolveCodexBin } from "./cli.js";
import { parseCodexLines } from "./transcript.js";

/**
 * `codex` argv for one headless turn, always with a `sandbox_mode`: `exec resume` takes no
 * `-s`, and without the override it would follow ~/.codex/config.toml's sandbox_mode.
 * `readOnly` is ISOLATED too: no tools of the user's, no shell, no web.
 */
export function codexSendArgs(
  body: string,
  sessionId: string | null,
  model: string | null,
  json = false,
  readOnly = false,
): string[] {
  return [
    "exec",
    ...(sessionId ? ["resume", sessionId] : []),
    "--skip-git-repo-check",
    ...(json ? ["--json"] : []),
    ...(model ? ["-m", model] : []),
    ...(readOnly ? ISOLATED : []),
    "-c",
    `sandbox_mode="${readOnly ? "read-only" : "workspace-write"}"`,
    "--",
    body,
  ];
}

/**
 * One headless turn in *cwd*, resuming *sessionId* (a new session when null).
 * Codex takes no allow/deny list on the command line, so `unattended` adds nothing:
 * the PreToolUse gate in `.codex/hooks.json` (SW-189) applies the workspace's rules.
 * `denied` is always empty: `codex exec --json` does not report refused calls.
 */
export async function codexStartTurn(
  key: string,
  cwd: string,
  body: string,
  sessionId: string | null,
  model: string | null,
  opts: TurnOptions = {},
): Promise<TurnResult | null> {
  // SECURITY: a PR-reconcile chat holds third-party PR text and has no gate, so it stays as
  // locked down as `codexReconcileCommand` started it.
  const args = codexSendArgs(body, sessionId, model, Boolean(opts.wait), isReconcileDir(cwd));
  const stdout = await runTurn(key, await resolveCodexBin(), args, cwd, Boolean(opts.wait));
  return stdout === null ? null : { denied: [] };
}

export function codexSignal(
  key: string,
  dir: string,
  src: { sessionFile: string | null; updatedAt: string | null } | null,
): Promise<{ signal: SessionSignal; lastActivity: string | null }> {
  return signalFrom(key, dir, src, parseCodexLines);
}

/** Reopens a session in a terminal; run from the workspace folder so the token path resolves. */
export function codexResumeCommand(
  sessionId: string | null,
  model: string | null,
  prompt?: string,
  // Codex has no Remote Control on a session (`remote-control` is a daemon subcommand), so it is ignored.
  opts: ResumeOptions = {},
): string {
  const resume = opts.last || sessionId;
  return [
    // CODEX_LAUNCH, but quiet at the workspaces root, which has no token.
    "WERKMEISTER_MCP_TOKEN=$(cat .werkmeister/token 2>/dev/null) codex",
    // `-m` after `resume`: the subcommand reads its own options.
    ...(resume ? ["resume"] : []),
    ...(model ? ["-m", shellQuote(model)] : []),
    // The id comes from a session file's contents, not a checked file name.
    ...(opts.last ? ["--last"] : sessionId ? [shellQuote(sessionId)] : []),
    ...(prompt ? [shellQuote(prompt)] : []),
  ].join(" ");
}

/** An interactive `codex` with its cwd inside *ws*; one with flags before `exec` counts as open (a pending nudge, never a fork). */
export const codexOpenIn = (ws: string): Promise<boolean> =>
  processOpenIn(ws, "codex", /^ (exec|e)( |$)/);
