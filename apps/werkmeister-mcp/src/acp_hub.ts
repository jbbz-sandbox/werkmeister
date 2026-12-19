/**
 * The daemon's ACP hub (spike): `werkmeister internal acp` relays post each session's activity
 * to `POST /api/acp/events`, and `GET /api/acp/stream` pushes it to the UIs. In memory only:
 * a daemon restart forgets it, and the next line each session sends brings it back.
 */

import { ACP_ACTIVITY_KINDS, type AcpActivity } from "werkmeister-core/acp_relay";

const MAX_TEXT = 120;
const MAX_ID = 200;

export interface AcpHub {
  publish(activity: AcpActivity): void;
  /** The latest line of each session it knows, oldest first. */
  snapshot(): AcpActivity[];
  /** Returns the unsubscribe. */
  subscribe(listener: (activity: AcpActivity) => void): () => void;
}

export function createAcpHub(opts: { keep?: number } = {}): AcpHub {
  const keep = opts.keep ?? 200;
  // A Map iterates in insertion order: delete-then-set keeps the stalest session first.
  const latest = new Map<string, AcpActivity>();
  const listeners = new Set<(activity: AcpActivity) => void>();
  return {
    publish(activity) {
      latest.delete(activity.sessionId);
      latest.set(activity.sessionId, activity);
      while (latest.size > keep) latest.delete(latest.keys().next().value as string);
      for (const listener of listeners) {
        try {
          listener(activity);
        } catch {
          // One broken stream must not starve the rest.
        }
      }
    },
    snapshot: () => [...latest.values()],
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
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
