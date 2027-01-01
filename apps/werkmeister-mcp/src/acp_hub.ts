/**
 * The daemon's ACP hub (spike): `werkmeister internal acp` relays post each session's activity
 * to `POST /api/acp/events`, and `GET /api/acp/stream` pushes it to the UIs. In memory only:
 * a daemon restart forgets it, and the next line each session sends brings it back.
 *
 * The same post carries the conversation (SW-1644), which `GET /api/acp/conversation` serves.
 * Its text must never reach a file or a log.
 */

import {
  ACP_ID_MAX,
  ACP_OPTIONS_MAX,
  ACP_TEXT_MAX,
  ACP_TITLE_MAX,
  type AcpEntry,
  AcpHistory,
} from "werkmeister-core/acp_conversation";
import { ACP_ACTIVITY_KINDS, type AcpActivity } from "werkmeister-core/acp_relay";
import { z } from "zod";

const MAX_TEXT = 120;
const MAX_ID = 200;
const TOTAL_MAX_BYTES = 32 * 1024 * 1024;

export interface AcpConversation {
  workspace: string;
  sessionId: string;
  entries: readonly AcpEntry[];
}

export interface AcpHub {
  publish(activity: AcpActivity): void;
  /** The latest line of each session it knows, oldest first. */
  snapshot(): AcpActivity[];
  /** Returns the unsubscribe. */
  subscribe(listener: (activity: AcpActivity) => void): () => void;
  publishEntry(entry: AcpEntry): void;
  /** Every history it holds, the quietest session first. */
  conversations(): AcpConversation[];
  /** Returns the unsubscribe. */
  subscribeEntries(listener: (entry: AcpEntry) => void): () => void;
}

function notify<T>(listeners: Set<(value: T) => void>, value: T): void {
  for (const listener of listeners) {
    try {
      listener(value);
    } catch {
      // One broken stream must not starve the rest.
    }
  }
}

export function createAcpHub(opts: { keep?: number; totalBytes?: number } = {}): AcpHub {
  const keep = opts.keep ?? 200;
  const totalMax = opts.totalBytes ?? TOTAL_MAX_BYTES;
  // A Map iterates in insertion order: delete-then-set keeps the stalest session first.
  const latest = new Map<string, AcpActivity>();
  const listeners = new Set<(activity: AcpActivity) => void>();
  const histories = new Map<string, AcpHistory>();
  const entryListeners = new Set<(entry: AcpEntry) => void>();
  let total = 0;
  const forget = (key: string) => {
    total -= histories.get(key)?.bytes ?? 0;
    histories.delete(key);
  };
  return {
    publish(activity) {
      latest.delete(activity.sessionId);
      latest.set(activity.sessionId, activity);
      while (latest.size > keep) latest.delete(latest.keys().next().value as string);
      notify(listeners, activity);
    },
    snapshot: () => [...latest.values()],
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publishEntry(entry) {
      // The workspace is part of the key: a workspace token may post any session id.
      const key = JSON.stringify([entry.workspace, entry.sessionId]);
      const history = histories.get(key) ?? new AcpHistory();
      forget(key);
      if (entry.type !== "reset") {
        history.add(entry);
        histories.set(key, history);
        total += history.bytes;
        while (total > totalMax) forget(histories.keys().next().value as string);
      }
      notify(entryListeners, entry);
    },
    conversations: () =>
      [...histories.values()].map(({ entries }) => ({
        workspace: entries[0].workspace,
        sessionId: entries[0].sessionId,
        entries,
      })),
    subscribeEntries(listener) {
      entryListeners.add(listener);
      return () => entryListeners.delete(listener);
    },
  };
}

const shortString = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max;

/** The well-formed activities in a posted body, texts cut to 120 characters; anything else is dropped. */
export function activitiesOf(body: unknown): AcpActivity[] {
  const events = (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) return [];
  return events.flatMap((e): AcpActivity[] => {
    if (!e || typeof e !== "object") return [];
    const { workspace, sessionId, kind, text, at } = e as Record<string, unknown>;
    if (!shortString(sessionId, MAX_ID)) return [];
    if (workspace !== null && !shortString(workspace, MAX_ID)) return [];
    if (!ACP_ACTIVITY_KINDS.includes(kind as AcpActivity["kind"])) return [];
    if (typeof text !== "string" || !text) return [];
    if (typeof at !== "number" || !Number.isFinite(at)) return [];
    return [
      {
        workspace,
        sessionId,
        kind: kind as AcpActivity["kind"],
        text: text.slice(0, MAX_TEXT),
        at,
      },
    ];
  });
}

const id = z.string().min(1).max(ACP_ID_MAX);
const label = z.string().max(ACP_ID_MAX);
const title = z.string().min(1).max(ACP_TITLE_MAX);
const base = { workspace: id, sessionId: id, id, at: z.number() };

const ENTRY: z.ZodType<AcpEntry> = z.discriminatedUnion("type", [
  z.object({
    ...base,
    type: z.literal("message"),
    role: z.enum(["user", "assistant"]),
    text: z.string().min(1).max(ACP_TEXT_MAX),
  }),
  z.object({
    ...base,
    type: z.literal("tool"),
    title,
    status: z.enum(["pending", "in_progress", "completed", "failed"]),
  }),
  z.object({
    ...base,
    type: z.literal("permission"),
    toolCallId: id.optional(),
    title,
    options: z.array(z.object({ optionId: label, name: label, kind: label })).max(ACP_OPTIONS_MAX),
    outcome: z
      .discriminatedUnion("outcome", [
        z.object({ outcome: z.literal("cancelled") }),
        z.object({ outcome: z.literal("selected"), optionId: label }),
      ])
      .optional(),
  }),
  z.object({
    ...base,
    type: z.literal("turn-end"),
    reason: z.enum(["finished", "cancelled", "failed"]),
  }),
  z.object({ ...base, type: z.literal("reset") }),
]);

/** The well-formed conversation entries in a posted body; anything else is dropped. */
export function entriesOf(body: unknown): AcpEntry[] {
  const entries = (body as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((e) => ENTRY.safeParse(e).data ?? []);
}
