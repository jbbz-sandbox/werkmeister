/**
 * The Cursor / Grok Build adapter (SW-1533) behind {@link HarnessAdapter}: Continue and resume
 * open `grok`, and the card reads the agent-state hook records. Everything that would read a
 * Grok session returns the contract's empty value or says it is not supported.
 * shortcut: no reader for ~/.grok/sessions: a signed-in 1.0.116 turn showed the files (summary.json, updates.jsonl, chat_history.jsonl, usage.json) but no reader is built on them yet (SW-1538).
 */
import { WorkspaceError } from "../../errors.js";
import { shellQuote } from "../../tool_bins.js";
import { processOpenIn, signalFrom } from "../sessions.js";
import { turnStatus } from "../turn.js";
import type { HarnessAdapter } from "../types.js";

const unsupported = (op: string): never => {
  throw new WorkspaceError(`${op} is not supported on the cursor harness.`);
};

export const cursorAdapter: HarnessAdapter = {
  id: "cursor",
  ask: async () => null,
  askJson: async () => null,
  askOrThrow: async () => unsupported("A headless question"),
  sendTurn: async () => unsupported("Sending a turn"),
  turnStatus,
  transcript: async (dir) => ({
    sessionId: null,
    workspacePath: dir,
    messages: [],
    sessionCount: 0,
    updatedAt: null,
  }),
  sessionSource: async (dir) => ({
    workspacePath: dir,
    projectDir: null,
    sessionFile: null,
    sessionId: null,
    sessionCount: 0,
    updatedAt: null,
  }),
  sessionStartDir: async () => null,
  listSessions: async () => [],
  parseSession: () => [],
  agentSignal: (key, dir, src) => signalFrom(key, dir, src, () => []),
  usage: async (name) => ({
    name,
    totals: { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 },
    estUsd: null,
    activeMinutes: null,
    byModel: [],
    sessions: [],
  }),
  // Grok has no Remote Control, so opts.remoteControl is ignored.
  resumeCommand: (sessionId, model, prompt, opts = {}) =>
    [
      "grok",
      ...(model ? ["-m", shellQuote(model)] : []),
      ...(opts.last ? ["--continue"] : sessionId ? ["--resume", shellQuote(sessionId)] : []),
      ...(prompt ? [shellQuote(prompt)] : []),
    ].join(" "),
  reconcileCommand: () => unsupported("PR reconcile"),
  // shortcut: sees `grok` only, not its `agent`/`gork` aliases; add them if someone starts Grok that way.
  openIn: (ws) =>
    processOpenIn(ws, "grok", /(^| )(-p|--single|--prompt-file|--prompt-json)( |=|$)|^ agent( |$)/),
};
