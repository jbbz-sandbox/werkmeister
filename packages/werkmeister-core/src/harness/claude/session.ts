/**
 * Driving a Claude Code session (SW-187: the Claude harness's session driver):
 * one headless turn per `claude-send`, the in-process turn registry, the
 * workspace list's agent signal and the terminal resume command. Callers pass
 * resolved folders; sandbox.ts maps session keys to them.
 */
import path from "node:path";
import { findWorkspaceRoot } from "../../gate.js";
import { candidateWorkspaceRoots } from "../../global_config.js";
import { shellQuote } from "../../tool_bins.js";
import { isReconcileDir, processOpenIn, signalFrom } from "../sessions.js";
import { runTurn } from "../turn.js";
import type {
  ResumeOptions,
  SessionMessage,
  SessionSignal,
  TurnOptions,
  TurnResult,
  TurnState,
} from "../types.js";
import { RECONCILE_DENY, resolveClaudeBin } from "./cli.js";
import { workspaceAllowRules, workspaceDenyRules } from "./hooks_gen.js";
import { findClaudeProjectDir, parseSessionLines, sessionPermissionMode } from "./transcript.js";

/**
 * The Claude harness's {@link SessionSignal}: the turn state, the agent's word, since when, and its question.
 *
 * @example
 * ```ts
 * import { type ClaudeSessionSignal } from "werkmeister-core/sdk";
 *
 * const signal: ClaudeSessionSignal = {
 *   state: "running",
 *   agent: "working",
 *   at: null,
 *   question: null,
 * };
 * console.log(signal.state, signal.agent);
 * ```
 */
export type ClaudeSessionSignal = SessionSignal;
export type ClaudeTurnState = TurnState;

/** The workspace list's agent signal ({@link signalFrom}) over Claude's transcript lines. */
export function sessionSignal(
  name: string,
  dir: string,
  src: { sessionFile: string | null; updatedAt: string | null } | null,
): Promise<{ signal: ClaudeSessionSignal; lastActivity: string | null }> {
  return signalFrom(name, dir, src, parseSessionLines);
}

/**
 * `claude` argv for one headless turn. The workspace's model is passed as a flag
 * rather than left to settings.json, where a hand-set value would win.
 */
export function claudeSendArgs(
  body: string,
  sessionId: string | null,
  model: string | null,
  opts: {
    allow?: string[];
    deny?: string[];
    json?: boolean;
    mode?: "auto" | "acceptEdits";
    strictMcp?: boolean;
  } = {},
): string[] {
  return [
    "-p",
    ...(opts.strictMcp ? ["--strict-mcp-config"] : []),
    // Comma-joined, and followed by another flag: both are variadic and would take the body as a rule.
    ...(opts.allow?.length ? ["--allowedTools", opts.allow.join(",")] : []),
    ...(opts.deny?.length ? ["--disallowedTools", opts.deny.join(",")] : []),
    "--permission-mode",
    opts.mode ?? "acceptEdits",
    ...(opts.json ? ["--output-format", "json"] : []),
    ...(model ? ["--model", model] : []),
    ...(sessionId ? ["--resume", sessionId] : []),
    body,
  ];
}

/**
 * Run one headless turn in *cwd* via `claude -p --resume <sessionId>`,
 * continuing that session on disk, or plain `claude -p` when *sessionId* is
 * null. `--resume` finds a session only from the folder it started in, so
 * *cwd* is that folder. *name* keys the turn registry.
 *
 * FIRE-AND-FORGET unless `wait`: {@link runTurn} detaches the child after a grace
 * period; callers poll `claude-transcript` to watch the reply appear (Claude Code
 * appends messages to the session JSONL as the turn progresses).
 *
 * Headless mode can't prompt for tool permissions; `acceptEdits` lets it edit
 * files in the workspace without stalling. A session that last ran in `auto`
 * keeps `auto`, so the classifier still approves what it approved there, with the
 * unattended deny rules under it (SW-1156); no other mode is carried. `unattended` instead grants the workspace's
 * autonomous rules under `acceptEdits`, and `wait` holds the child to its end
 * and returns what it was refused (`claude -p` exits 0 either way).
 */
export async function startTurn(
  name: string,
  cwd: string,
  body: string,
  sessionId: string | null,
  model: string | null,
  opts: TurnOptions = {},
): Promise<TurnResult | null> {
  const bin = await resolveClaudeBin();
  const root = opts.unattended;
  const projectDir = !root && sessionId ? await findClaudeProjectDir(cwd) : null;
  const mode = projectDir
    ? await sessionPermissionMode(path.join(projectDir, `${sessionId}.jsonl`))
    : null;
  const args = claudeSendArgs(body, sessionId, model, {
    ...(root && {
      allow: workspaceAllowRules(root, true),
      deny: workspaceDenyRules(root, true),
    }),
    json: opts.wait,
    // Nobody watches a headless turn, so the classifier gets the unattended deny floor under it,
    // --claude-token rules included (SW-1299). Configured roots, as a worktree cwd has its own `.werkmeister/`.
    ...(mode === "auto" && {
      mode,
      deny: workspaceDenyRules(findWorkspaceRoot(cwd, candidateWorkspaceRoots()) ?? cwd, true),
    }),
    // SECURITY: the chat holds the PR author's text. Last, so it wins over a recorded `auto`; the unattended
    // deny floor stays under it, as it also refuses werkmeister's own MCP tools.
    ...(isReconcileDir(cwd) && {
      mode: "acceptEdits" as const,
      deny: [...RECONCILE_DENY, ...workspaceDenyRules(cwd, true)],
      strictMcp: true,
    }),
  });

  const stdout = await runTurn(name, bin, args, cwd, Boolean(opts.wait));
  return stdout === null ? null : { denied: deniedIn(stdout) };
}

/** `tool: command` for each call in a `--output-format json` result's `permission_denials`. */
export function deniedIn(stdout: string): string[] {
  let result: { permission_denials?: Array<{ tool_name?: string; tool_input?: any }> };
  try {
    result = JSON.parse(stdout);
  } catch {
    return [];
  }
  const calls = (result.permission_denials ?? []).map((d) => {
    const detail = String(d.tool_input?.command ?? "")
      .split("\n")[0]
      .slice(0, 120);
    return detail ? `${d.tool_name}: ${detail}` : String(d.tool_name);
  });
  return [...new Set(calls)];
}

// A send succeeding and an idle notice arriving prove nothing: a UserPromptSubmit hook can drop the prompt.
/**
 * Tells whether a message you sent to a session actually ran there: true when the
 * transcript holds a user turn, logged after `sentAt`, whose text contains the message.
 * Runs in-process on messages you already read.
 *
 * @param messages - The session's messages, for example `messages` from {@link getClaudeTranscript}.
 * @param relay - When the message was sent (`sentAt`, ISO) and its `text`.
 * @returns True once the session has picked the message up.
 *
 * @example
 * ```ts
 * import { getClaudeTranscript, relayPickedUp, sendToClaudeSession } from "werkmeister-core/sdk";
 *
 * const relay = { sentAt: new Date().toISOString(), text: "Run the tests again." };
 * await sendToClaudeSession("my-workspace", relay.text);
 * const { messages } = await getClaudeTranscript("my-workspace");
 * console.log(relayPickedUp(messages, relay) ? "picked up" : "not yet");
 * ```
 */
export function relayPickedUp(
  messages: SessionMessage[],
  relay: { sentAt: string; text: string },
): boolean {
  const sentAt = Date.parse(relay.sentAt);
  return messages.some(
    (m) =>
      m.role === "user" &&
      m.timestamp !== null &&
      Date.parse(m.timestamp) > sentAt &&
      m.text.includes(relay.text),
  );
}

/** An interactive `claude` (not a `-p` turn) with its cwd inside *ws*. */
export const claudeOpenIn = (ws: string): Promise<boolean> =>
  processOpenIn(ws, "claude", /(^| )(-p|--print)( |$)/);

/** The shell command that reopens a workspace session in a terminal. */
export function claudeResumeCommand(
  sessionId: string | null,
  model: string | null,
  prompt?: string,
  opts: ResumeOptions & { reconcile?: boolean } = {},
): string {
  return [
    "claude",
    // `=`, as the flag is variadic: after a space it would take a prompt that follows as a rule.
    ...(opts.reconcile
      ? [
          "--strict-mcp-config",
          `--disallowedTools=${RECONCILE_DENY.join(",")}`,
          "--permission-mode acceptEdits",
        ]
      : []),
    ...(model ? ["--model", shellQuote(model)] : []),
    ...(opts.last ? ["--continue"] : sessionId ? ["--resume", sessionId] : []),
    ...(opts.remoteControl ? ["--remote-control", shellQuote(opts.remoteControl)] : []),
    ...(prompt ? [shellQuote(prompt)] : []),
  ].join(" ");
}
