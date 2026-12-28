/**
 * What `GET /api/events/stream` sends: a snapshot of the state it keeps, then one action per change,
 * each on a named channel (`workspace:/<name>`, `daemon:/`). In memory only, and only while a client
 * is connected: the sources that feed it (file watches, Docker events) stop with the last one.
 */

import type { DaemonEvent } from "werkmeister-core/daemon_client";

/** A source that hangs or fails must not hold a client's snapshot back longer than this. */
const READY_MS = 5000;

export interface EventClient {
  snapshot(events: DaemonEvent[]): void;
  action(event: DaemonEvent): void;
}

export interface EventHub {
  /** Sends *event* and keeps it for later snapshots; an unchanged value sends nothing, null drops the kept one. */
  set(event: DaemonEvent): void;
  /** Sends *event* once, never in a snapshot: for state that would be stale by the next one. */
  emit(event: DaemonEvent): void;
  /** Runs *start* when the first client connects; the stop it returns runs when the last one leaves. */
  source(start: () => Promise<() => void>): void;
  /** Returns the unsubscribe. */
  subscribe(client: EventClient): () => void;
}

export function createEventHub(
  opts: { onError?: (e: unknown) => void; readyMs?: number } = {},
): EventHub {
  const kept = new Map<string, { event: DaemonEvent; json: string }>();
  const listeners = new Set<(event: DaemonEvent, isKept: boolean) => void>();
  const sources: (() => Promise<() => void>)[] = [];
  let run: { ready: Promise<unknown>; stop: () => void } | null = null;

  const start = () => {
    const stops: (() => void)[] = [];
    let stopped = false;
    const ready = Promise.all(
      sources.map(async (s) => {
        try {
          // After `run` is assigned: `set` drops what a source sends before that.
          await null;
          if (stopped) return;
          const stop = await s();
          if (stopped) stop();
          else stops.push(stop);
        } catch (e) {
          opts.onError?.(e);
        }
      }),
    );
    return {
      ready,
      stop: () => {
        stopped = true;
        for (const stop of stops) stop();
      },
    };
  };

  const send = (event: DaemonEvent, isKept: boolean) => {
    for (const listener of listeners) {
      try {
        listener(event, isKept);
      } catch {
        // One broken stream must not starve the rest.
      }
    }
  };

  return {
    set(event) {
      // With no client nothing refreshes the kept state, so it would be stale by the next snapshot.
      if (!run) return;
      const key = `${event.channel} ${event.type}`;
      const json = JSON.stringify(event.value);
      if (event.value === null ? !kept.has(key) : kept.get(key)?.json === json) return;
      if (event.value === null) kept.delete(key);
      else kept.set(key, { event, json });
      send(event, true);
    },
    emit: (event) => send(event, false),
    source: (s) => void sources.push(s),
    subscribe(client) {
      run ??= start();
      let left = false;
      // Until the snapshot is out: kept events will be in it, so only the others wait their turn.
      let waiting: DaemonEvent[] | null = [];
      const listener = (event: DaemonEvent, isKept: boolean) => {
        if (!waiting) client.action(event);
        else if (!isKept) waiting.push(event);
      };
      listeners.add(listener);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise((r) => {
        timer = setTimeout(r, opts.readyMs ?? READY_MS);
      });
      void Promise.race([run.ready, late]).then(() => {
        clearTimeout(timer);
        if (left) return;
        client.snapshot([...kept.values()].map((k) => k.event));
        const queued = waiting ?? [];
        waiting = null;
        for (const event of queued) client.action(event);
      });
      return () => {
        if (left) return;
        left = true;
        listeners.delete(listener);
        if (listeners.size) return;
        run?.stop();
        run = null;
        kept.clear();
      };
    },
  };
}
