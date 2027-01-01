/**
 * The Cursor / Grok Build adapter (SW-1533) behind {@link HarnessAdapter}: Continue and resume
 * open `grok`, the card reads the agent-state hook records, and ./sessions.ts reads Grok's session
 * files. Sending a turn, a headless question and PR reconcile say they are not supported.
 */
import { WorkspaceError } from "../../errors.js";
import { shellQuote } from "../../tool_bins.js";
import { processOpenIn, signalFrom } from "../sessions.js";
import { turnStatus } from "../turn.js";
import type { HarnessAdapter } from "../types.js";
import {
  grokListSessionsIn,
  grokSessionSourceIn,
  grokSessionStartDir,
  grokTranscriptIn,
  grokUsageForDir,
  parseGrokLines,
} from "./sessions.js";

const unsupported = (op: string): never => {
  throw new WorkspaceError(`${op} is not supported on the cursor harness.`);
};

export const cursorAdapter: HarnessAdapter = {
  id: "cursor",
  ask: async () => null,
  askJson: async () => null,
  askOrThrow: async () => unsupported("A headless question"),
  askRepo: async () => unsupported("A question about a repo"),
  sendTurn: async () => unsupported("Sending a turn"),
  turnStatus,
  transcript: grokTranscriptIn,
  sessionSource: grokSessionSourceIn,
  sessionStartDir: grokSessionStartDir,
  listSessions: grokListSessionsIn,
  parseSession: parseGrokLines,
  agentSignal: (key, dir, src) => signalFrom(key, dir, src, parseGrokLines),
  usage: grokUsageForDir,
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
