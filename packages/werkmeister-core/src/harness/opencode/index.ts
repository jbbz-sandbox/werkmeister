/** The OpenCode adapter (SW-385): sessions over `opencode run` behind {@link HarnessAdapter}. */
import { WorkspaceError } from "../../errors.js";
import { turnStatus } from "../turn.js";
import type { HarnessAdapter } from "../types.js";
import { askOpencode, askOpencodeJson, askOpencodeRepo, askOpencodeStrict } from "./cli.js";
import { opencodeOpenIn, opencodeResumeCommand, sessionSignal, startTurn } from "./session.js";
import {
  listSessionsIn,
  parseLive,
  sessionSourceIn,
  transcriptIn,
  usageForDir,
} from "./transcript.js";

const unsupported = (op: string): never => {
  throw new WorkspaceError(`${op} is not supported on the opencode harness.`);
};

export const opencodeAdapter: HarnessAdapter = {
  id: "opencode",
  ask: askOpencode,
  askJson: askOpencodeJson,
  askOrThrow: askOpencodeStrict,
  askRepo: askOpencodeRepo,
  sendTurn: startTurn,
  turnStatus,
  transcript: transcriptIn,
  sessionSource: (dir, sessionId) => sessionSourceIn(dir, sessionId),
  // listSessionsIn keeps only sessions started in *dir*.
  sessionStartDir: async (dir, id) =>
    (await listSessionsIn(dir)).some((s) => s.sessionId === id) ? dir : null,
  listSessions: listSessionsIn,
  parseSession: parseLive,
  agentSignal: sessionSignal,
  usage: usageForDir,
  resumeCommand: opencodeResumeCommand,
  reconcileCommand: () => unsupported("PR reconcile"),
  openIn: opencodeOpenIn,
};
