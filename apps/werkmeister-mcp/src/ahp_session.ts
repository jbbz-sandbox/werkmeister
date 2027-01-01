/** What `/ahp` lists of a relayed session (SW-1645): the title is the only conversation text it holds. */

import { createHash } from "node:crypto";
import {
  ChatInteractivity,
  SessionLifecycle,
  type SessionState,
  SessionStatus,
  type SessionSummary,
} from "@microsoft/agent-host-protocol";
import type { AcpEntry } from "werkmeister-core/acp_conversation";
import { iso } from "./ahp_chat.js";

export const SESSION = "ahp-session:/";
export const CHAT = "ahp-chat:/";
const PROJECT = "werkmeister-workspace:/";
export const PROVIDER = "werkmeister";
const MAX_TITLE = 80;
/** Enough of a prompt to find its first line that is not blank. */
const MAX_PROMPT = 1000;

export interface SessionRecord {
  key: string;
  workspace: string;
  sessionId: string;
  /** The first prompt, as far as the title needs it; it can arrive in pieces. */
  prompt?: { id: string; text: string };
  createdAt: string;
  modifiedAt: string;
  activity?: string;
  /** Permission requests nobody has answered. */
  asking: Set<string>;
  turn: "running" | "ended" | "failed";
  meta: Record<string, unknown>;
}

/** A hash, since a session id can hold any character and a URI can't. */
export const keyOf = (workspace: string, sessionId: string): string =>
  createHash("sha256")
    .update(JSON.stringify([workspace, sessionId]))
    .digest("hex")
    .slice(0, 32);

/** Keeps the list's view of a session in step with one entry. */
export function track(rec: SessionRecord, entry: AcpEntry): void {
  rec.modifiedAt = iso(entry.at);
  switch (entry.type) {
    case "reset":
      rec.prompt = undefined;
      rec.asking.clear();
      rec.turn = "running";
      return;
    case "turn-end":
      rec.asking.clear();
      rec.turn = entry.reason === "failed" ? "failed" : "ended";
      return;
    case "message":
      rec.turn = "running";
      if (entry.role !== "user") return;
      rec.prompt ??= { id: entry.id, text: "" };
      if (rec.prompt.id === entry.id)
        rec.prompt.text = (rec.prompt.text + entry.text).slice(0, MAX_PROMPT);
      return;
    case "permission":
      if (rec.turn !== "running") return;
      if (entry.outcome) rec.asking.delete(entry.id);
      else rec.asking.add(entry.id);
  }
}

export function titleOf({ workspace, prompt }: SessionRecord): string {
  const line = prompt?.text
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean);
  const title = line ? `${workspace} · ${line}` : workspace;
  return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title;
}

export function statusOf({ asking, turn }: SessionRecord): SessionStatus {
  if (turn === "failed") return SessionStatus.Error;
  if (turn === "ended") return SessionStatus.Idle;
  return asking.size ? SessionStatus.InputNeeded : SessionStatus.InProgress;
}

export const chatSummaryOf = (rec: SessionRecord) => ({
  resource: CHAT + rec.key,
  title: titleOf(rec),
  status: statusOf(rec),
  interactivity: ChatInteractivity.ReadOnly,
});

const metadataOf = (rec: SessionRecord) => ({
  provider: PROVIDER,
  title: titleOf(rec),
  status: statusOf(rec),
  ...(rec.activity && { activity: rec.activity }),
  // VS Code groups the list by this name. Not the folder's path, which it would try to browse through this host.
  project: { uri: PROJECT + keyOf(rec.workspace, ""), displayName: rec.workspace },
  defaultChat: CHAT + rec.key,
  _meta: rec.meta,
});

export const summaryOf = (rec: SessionRecord): SessionSummary => ({
  ...metadataOf(rec),
  resource: SESSION + rec.key,
  createdAt: rec.createdAt,
  modifiedAt: rec.modifiedAt,
  chats: [chatSummaryOf(rec)],
});

export const sessionOf = (rec: SessionRecord): SessionState => ({
  ...metadataOf(rec),
  lifecycle: SessionLifecycle.Ready,
  activeClients: [],
  chats: [{ ...chatSummaryOf(rec), modifiedAt: rec.modifiedAt }],
});
