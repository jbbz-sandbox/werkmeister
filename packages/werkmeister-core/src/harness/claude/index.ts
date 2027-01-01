/** The Claude Code adapter: today's behaviour behind {@link HarnessAdapter} (SW-187). */
import { turnStatus } from "../turn.js";
import type { HarnessAdapter } from "../types.js";
import { askClaudeRepo } from "./ask_repo.js";
import { askClaude, askClaudeJson, askClaudeStrict, reconcileCommand } from "./cli.js";
import { claudeOpenIn, claudeResumeCommand, sessionSignal, startTurn } from "./session.js";
import {
  listSessionsIn,
  parseSessionLines,
  sessionPermissionMode,
  sessionSourceIn,
  sessionStartDir,
  transcriptIn,
} from "./transcript.js";
import { usageForDir } from "./usage.js";

export const claudeAdapter: HarnessAdapter = {
  id: "claude",
  ask: askClaude,
  askJson: askClaudeJson,
  askOrThrow: askClaudeStrict,
  askRepo: askClaudeRepo,
  sendTurn: startTurn,
  turnStatus,
  transcript: transcriptIn,
  sessionSource: sessionSourceIn,
  sessionStartDir: (_dir, sessionId) => sessionStartDir(sessionId),
  listSessions: listSessionsIn,
  parseSession: parseSessionLines,
  agentSignal: sessionSignal,
  usage: usageForDir,
  resumeCommand: claudeResumeCommand,
  reconcileCommand,
  openIn: claudeOpenIn,
  permissionMode: sessionPermissionMode,
};
