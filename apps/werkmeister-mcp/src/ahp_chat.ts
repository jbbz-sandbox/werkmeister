/** The Agent Host Protocol actions that one relayed entry becomes (SW-1645). Nothing here keeps state. */

import {
  ActionType,
  type ChatAction,
  ChatInputResponseKind,
  type ChatState,
  MessageKind,
  ResponsePartKind,
  ToolCallConfirmationReason,
} from "@microsoft/agent-host-protocol";
import type { AcpEntry } from "werkmeister-core/acp_conversation";

const LAST_DATE_MS = 8.64e15;

/** A posted `at` is any number, and toISOString throws past the last date. */
export const iso = (at: number): string =>
  new Date(Math.min(Math.max(at, 0), LAST_DATE_MS)).toISOString();

type Of<T extends AcpEntry["type"]> = Extract<AcpEntry, { type: T }>;
type Parts = ChatState["turns"][number]["responseParts"];

const started = (turnId: string, at: number, text: string, kind: MessageKind): ChatAction => ({
  type: ActionType.ChatTurnStarted,
  turnId,
  startedAt: iso(at),
  message: { text, origin: { kind } },
});

/** Which turn is over, and after how long. */
const endOf = (turn: NonNullable<ChatState["activeTurn"]>, at: number) => ({
  turnId: turn.id,
  duration: Math.max(0, Date.parse(iso(at)) - Date.parse(turn.startedAt)),
});

const holdsTool = (parts: Parts, id: string): boolean =>
  parts.some((p) => p.kind === ResponsePartKind.ToolCall && p.toolCall.toolCallId === id);
const holdsRequest = (parts: Parts, id: string): boolean =>
  parts.some((p) => p.kind === ResponsePartKind.InputRequest && p.request.id === id);

function turnEnd({ activeTurn }: ChatState, entry: Of<"turn-end">): ChatAction[] {
  if (!activeTurn) return [];
  const end = endOf(activeTurn, entry.at);
  if (entry.reason === "cancelled") return [{ ...end, type: ActionType.ChatTurnCancelled }];
  if (entry.reason === "finished") return [{ ...end, type: ActionType.ChatTurnComplete }];
  const error = { errorType: "turn-failed", message: "The turn failed" };
  return [{ ...end, type: ActionType.ChatError, part: { kind: ResponsePartKind.Error, error } }];
}

function prompt({ activeTurn }: ChatState, { id, at, text }: Of<"message">): ChatAction[] {
  // The next piece of a long prompt: start its turn again with all of it.
  if (activeTurn?.id === id)
    return [started(id, at, activeTurn.message.text + text, MessageKind.User)];
  const start = started(id, at, text, MessageKind.User);
  return activeTurn
    ? [{ ...endOf(activeTurn, at), type: ActionType.ChatTurnComplete }, start]
    : [start];
}

function reply(parts: Parts, turnId: string, { id, text }: Of<"message">): ChatAction[] {
  return parts.some((p) => p.kind === ResponsePartKind.Markdown && p.id === id)
    ? [{ type: ActionType.ChatDelta, turnId, partId: id, content: text }]
    : [
        {
          type: ActionType.ChatResponsePart,
          turnId,
          part: { kind: ResponsePartKind.Markdown, id, content: text },
        },
      ];
}

function tool(parts: Parts, turnId: string, { id, title, status }: Of<"tool">): ChatAction[] {
  const call = { turnId, toolCallId: id };
  const actions: ChatAction[] = [];
  if (!holdsTool(parts, id))
    actions.push({
      ...call,
      type: ActionType.ChatToolCallStart,
      toolName: "tool",
      displayName: title,
    });
  actions.push({
    ...call,
    type: ActionType.ChatToolCallReady,
    invocationMessage: title,
    confirmed: ToolCallConfirmationReason.NotNeeded,
  });
  if (status === "completed" || status === "failed")
    actions.push({
      ...call,
      type: ActionType.ChatToolCallComplete,
      result: { success: status === "completed", pastTenseMessage: title },
    });
  return actions;
}

function responseTo({ outcome, options }: Of<"permission">): ChatInputResponseKind {
  if (outcome?.outcome !== "selected") return ChatInputResponseKind.Cancel;
  const picked = options.find((o) => o.optionId === outcome.optionId);
  return picked?.kind?.startsWith("allow")
    ? ChatInputResponseKind.Accept
    : ChatInputResponseKind.Decline;
}

function permission(parts: Parts, entry: Of<"permission">): ChatAction[] {
  const { id, title, outcome } = entry;
  const actions: ChatAction[] = [];
  if (!holdsRequest(parts, id))
    actions.push({
      type: ActionType.ChatInputRequested,
      request: { id, message: `Permission needed: ${title}` },
    });
  if (outcome)
    actions.push({
      type: ActionType.ChatInputCompleted,
      requestId: id,
      response: responseTo(entry),
    });
  return actions;
}

/** What *entry* does to a chat that reads *state*. */
export function actionsFor(state: ChatState, entry: AcpEntry): ChatAction[] {
  if (entry.type === "reset") return [{ type: ActionType.ChatTruncated }];
  if (entry.type === "turn-end") return turnEnd(state, entry);
  if (entry.type === "message" && entry.role === "user") return prompt(state, entry);

  const { activeTurn, turns } = state;
  // Late news of a turn that is over: it would open one that never ends.
  if (entry.type !== "message") {
    const over = ({ responseParts: p }: ChatState["turns"][number]) =>
      holdsTool(p, entry.id) || holdsRequest(p, entry.id);
    if (turns.some(over) || (!activeTurn && turns.length)) return [];
  }

  const turnId = activeTurn?.id ?? `before-${entry.id}`;
  const parts = activeTurn?.responseParts ?? [];
  const missing = turns.length ? "" : "(earlier messages are not kept)";
  const opened = activeTurn
    ? []
    : [started(turnId, entry.at, missing, MessageKind.SystemNotification)];
  if (entry.type === "message") return [...opened, ...reply(parts, turnId, entry)];
  if (entry.type === "tool") return [...opened, ...tool(parts, turnId, entry)];
  return [...opened, ...permission(parts, entry)];
}
