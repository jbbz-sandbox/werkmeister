/** Reads the conversation out of a relayed ACP stream (SW-1644); acp_relay.ts feeds it each message. */

import { randomUUID } from "node:crypto";
import {
  ACP_ID_MAX,
  ACP_OPTIONS_MAX,
  ACP_TEXT_MAX,
  ACP_TITLE_MAX,
  type AcpEntryBody,
  type AcpRole,
  type AcpToolStatus,
} from "./acp_conversation.js";

export type Rpc = {
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: unknown;
};
export type Fields = Record<string, unknown>;

export const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
export const key = (id: Rpc["id"]) => (id === undefined || id === null ? null : String(id));

const TOOL_STATUSES: readonly unknown[] = ["pending", "in_progress", "completed", "failed"];

const fieldsOf = (v: unknown): Fields => (v && typeof v === "object" ? (v as Fields) : {});
const listOf = (v: unknown): Fields[] => (Array.isArray(v) ? v.map(fieldsOf) : []);
const cutId = (v: unknown): string => (str(v) ?? "").slice(0, ACP_ID_MAX);

/** A content block's text; a resource by its name only, never its content. */
function blockText(block: Fields): string {
  const type = str(block["type"]) ?? "content";
  if (type === "text") return str(block["text"]) ?? "";
  const name = type.startsWith("resource")
    ? (block["name"] ?? block["uri"] ?? fieldsOf(block["resource"])["uri"])
    : undefined;
  return `[${cutId(type)}${name ? ` ${cutId(name)}` : ""}]`;
}

type Permission = Extract<AcpEntryBody, { type: "permission" }>;
type Tool = Extract<AcpEntryBody, { type: "tool" }>;
type TurnEnd = Extract<AcpEntryBody, { type: "turn-end" }>["reason"];
/** A client's prompt; *ended* once it is answered. */
type Prompt = { id: string; text: string; ended?: TurnEnd };

/**
 * What the session says, as {@link AcpEntryBody}s. It copies named fields only: tool input and
 * output, file contents, thinking and account messages pass through the same stream and never leave it.
 */
export class ConversationReader {
  /** Client request id → the session its session/load replays. */
  private readonly loading = new Map<string, string>();
  /**
   * Session → its unanswered prompts, oldest first. Only the first has been sent on: the agent still works on
   * that one, so a later one's text waits, or the first one's updates would land in the later one's turn.
   */
  private readonly prompts = new Map<string, Prompt[]>();
  /** Agent request id → the permission it asks for. */
  private readonly permissions = new Map<string, { sessionId: string; asked: Permission }>();
  /** Session → tool call id → its last state. */
  private readonly tools = new Map<string, Map<string, Tool>>();
  /** Session → the message being said, for an agent that sends no messageId. */
  private readonly speaking = new Map<string, { role: AcpRole; id: string }>();

  constructor(private readonly send: (sessionId: string, body: AcpEntryBody) => void) {}

  client(msg: Rpc): void {
    const id = key(msg.id);
    if (msg.method === undefined) {
      if (id) this.permissionAnswered(id, msg);
      return;
    }
    const sessionId = str(msg.params?.["sessionId"]);
    if (!sessionId || !id) return;
    if (msg.method === "session/load") {
      this.loading.set(id, sessionId);
      this.tools.delete(sessionId);
      this.prompts.delete(sessionId);
      this.other(sessionId, { type: "reset", id: randomUUID() });
    } else if (msg.method === "session/prompt") {
      const text = listOf(msg.params?.["prompt"]).map(blockText).join("\n");
      const queue = this.prompts.get(sessionId) ?? [];
      this.prompts.set(sessionId, queue);
      if (queue.push({ id, text }) === 1) this.begin(sessionId, text);
    }
  }

  private begin(sessionId: string, text: string): void {
    this.speaking.delete(sessionId);
    this.say(sessionId, "user", text);
  }

  agent(msg: Rpc): void {
    const id = key(msg.id);
    const sessionId = str(msg.params?.["sessionId"]);
    if (msg.method === undefined) {
      if (id) this.answered(id, msg);
    } else if (msg.method === "$/cancel_request") {
      // A withdrawn permission request: the client may never answer it.
      const asked = key(msg.params?.["requestId"] as Rpc["id"]);
      if (asked) this.permissionAnswered(asked, msg);
    } else if (!sessionId) return;
    else if (msg.method === "session/update")
      this.onUpdate(sessionId, fieldsOf(msg.params?.["update"]));
    else if (msg.method === "session/request_permission" && id)
      this.permissionAsked(id, sessionId, msg.params ?? {});
  }

  /** The agent is gone: nothing still waiting for an answer will get one. */
  close(): void {
    for (const [sessionId, queue] of this.prompts) {
      for (const p of queue) p.ended ??= "cancelled";
      this.endTurns(sessionId, queue);
    }
    for (const sessionId of this.loading.values()) this.ended(sessionId, "cancelled");
    this.loading.clear();
  }

  private answered(id: string, msg: Rpc): void {
    const failed = msg.error !== undefined;
    const loaded = this.loading.get(id);
    this.loading.delete(id);
    if (loaded) this.ended(loaded, failed ? "failed" : "finished");
    for (const [sessionId, queue] of this.prompts) {
      const prompt = queue.find((p) => p.id === id && !p.ended);
      if (!prompt) continue;
      const cancelled = msg.result?.["stopReason"] === "cancelled";
      prompt.ended = failed ? "failed" : cancelled ? "cancelled" : "finished";
      this.endTurns(sessionId, queue);
    }
  }

  /** Ends each answered prompt at the front of *queue* and starts the one behind it. */
  private endTurns(sessionId: string, queue: Prompt[]): void {
    for (let first = queue[0]; first?.ended; first = queue[0]) {
      queue.shift();
      this.ended(sessionId, first.ended);
      if (queue.length) this.begin(sessionId, queue[0].text);
    }
    if (!queue.length) this.prompts.delete(sessionId);
  }

  private ended(sessionId: string, reason: TurnEnd): void {
    this.other(sessionId, { type: "turn-end", id: randomUUID(), reason });
  }

  private onUpdate(sessionId: string, update: Fields): void {
    const text = () => blockText(fieldsOf(update["content"]));
    switch (update["sessionUpdate"]) {
      case "agent_message_chunk":
        this.say(sessionId, "assistant", text(), update["messageId"]);
        return;
      case "user_message_chunk":
        // Only a replay: an agent that echoes a live prompt would double it.
        if ([...this.loading.values()].includes(sessionId))
          this.say(sessionId, "user", text(), update["messageId"]);
        return;
      case "tool_call":
      case "tool_call_update":
        this.toolChanged(sessionId, update);
    }
  }

  private say(sessionId: string, role: AcpRole, text: string, messageId?: unknown): void {
    if (!text) return;
    const now = this.speaking.get(sessionId);
    const id = cutId(messageId) || (now?.role === role ? now.id : randomUUID());
    this.speaking.set(sessionId, { role, id });
    for (let i = 0; i < text.length; i += ACP_TEXT_MAX)
      this.send(sessionId, { type: "message", id, role, text: text.slice(i, i + ACP_TEXT_MAX) });
  }

  /** Any entry but a message ends the message being said. */
  private other(sessionId: string, body: AcpEntryBody): void {
    this.speaking.delete(sessionId);
    this.send(sessionId, body);
  }

  private toolChanged(sessionId: string, update: Fields): void {
    const id = cutId(update["toolCallId"]);
    if (!id) return;
    const tools = this.tools.get(sessionId) ?? new Map<string, Tool>();
    this.tools.set(sessionId, tools);
    const before = tools.get(id);
    const status = TOOL_STATUSES.includes(update["status"])
      ? (update["status"] as AcpToolStatus)
      : (before?.status ?? "pending");
    const title =
      str(update["title"])?.slice(0, ACP_TITLE_MAX) || (before?.title ?? "Using a tool");
    if (before?.status === status && before.title === title) return;
    const tool: Tool = { type: "tool", id, title, status };
    tools.set(id, tool);
    this.other(sessionId, tool);
  }

  private permissionAsked(id: string, sessionId: string, params: Fields): void {
    const toolCall = fieldsOf(params["toolCall"]);
    const toolCallId = cutId(toolCall["toolCallId"]);
    const asked: Permission = {
      type: "permission",
      // The request's own id repeats: each relay run counts from the start.
      id: randomUUID(),
      ...(toolCallId ? { toolCallId } : {}),
      title:
        str(toolCall["title"])?.slice(0, ACP_TITLE_MAX) ||
        (this.tools.get(sessionId)?.get(toolCallId)?.title ?? "a permission"),
      options: listOf(params["options"])
        .slice(0, ACP_OPTIONS_MAX)
        .map((o) => ({
          optionId: cutId(o["optionId"]),
          name: cutId(o["name"]),
          kind: cutId(o["kind"]),
        })),
    };
    this.permissions.set(id, { sessionId, asked });
    this.other(sessionId, asked);
  }

  private permissionAnswered(id: string, msg: Rpc): void {
    const pending = this.permissions.get(id);
    if (!pending) return;
    this.permissions.delete(id);
    const optionId = cutId(fieldsOf(msg.result?.["outcome"])["optionId"]);
    this.other(pending.sessionId, {
      ...pending.asked,
      outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" },
    });
  }
}
