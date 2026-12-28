/**
 * Following the daemon's event stream, and polling only while it is down. Free of any `vscode`
 * import, like poll.ts, so the reconnect rules run under `node --test`.
 */

import type { DaemonEvent, streamEvents } from "werkmeister-core/daemon_client";
import { followWhileVisible, pollWhileVisible, type VisibilitySource } from "./poll.js";

export interface EventFollower {
  /** All the daemon keeps, on every connect: replace, don't merge. */
  snapshot?(events: DaemonEvent[]): void;
  action?(event: DaemonEvent): void;
  /** The stream is up (after every snapshot) or went down. */
  state?(up: boolean): void;
  /** What to do instead while the stream is down; the first run is on opening, before it is up. */
  fallback?: {
    poll(): void;
    everyMs: number;
    /** Poll while the stream is up too, as long as this holds. */
    alsoWhile?(): boolean;
  };
}

/** *source*, visible only while *on* holds too; `changed()` looks at *on* again. */
function visibleWhile(source: VisibilitySource, on: () => boolean) {
  const listeners = new Set<(e: { visible: boolean }) => void>();
  return {
    get visible() {
      return source.visible && on();
    },
    onDidChangeVisibility(listener: (e: { visible: boolean }) => void) {
      listeners.add(listener);
      const sub = source.onDidChangeVisibility((e) => listener({ visible: e.visible && on() }));
      return {
        dispose() {
          listeners.delete(listener);
          sub.dispose();
        },
      };
    },
    changed() {
      for (const listener of listeners) listener({ visible: source.visible && on() });
    },
  };
}

/**
 * Follow while the source is visible, reconnecting *retryMs* after a drop or a refusal (a daemon
 * restart, or one too old for the route). Hiding the view is no drop, so it says nothing; showing it
 * again says "up" again, as what a follower shows may have changed meanwhile.
 */
export function followEvents(
  source: VisibilitySource,
  open: typeof streamEvents,
  followers: readonly EventFollower[],
  retryMs: number,
): () => void {
  let up: boolean | undefined;
  const polls = followers.flatMap(({ fallback: f }) => {
    if (!f) return [];
    const gate = visibleWhile(source, () => !up || !!f.alsoWhile?.());
    return [{ gate, stop: pollWhileVisible(gate, () => f.poll(), f.everyMs) }];
  });
  const tell = (what: (f: EventFollower) => void) => {
    for (const f of followers) what(f);
    for (const p of polls) p.gate.changed();
  };
  const state = (next: boolean) => {
    if (!next && up === false) return;
    up = next;
    tell((f) => f.state?.(next));
  };
  const unfollow = followWhileVisible(source, () => {
    let stopped = false;
    let tail: { stop: () => void } | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const follow = () => {
      const t = open({
        snapshot(events) {
          if (stopped) return;
          tell((f) => f.snapshot?.(events));
          state(true);
        },
        action(event) {
          if (!stopped) tell((f) => f.action?.(event));
        },
      });
      tail = t;
      const again = () => {
        if (stopped) return;
        state(false);
        retry = setTimeout(follow, retryMs);
      };
      t.done.then(again, again);
    };
    follow();
    return () => {
      stopped = true;
      clearTimeout(retry);
      tail?.stop();
    };
  });
  return () => {
    unfollow();
    for (const p of polls) p.stop();
  };
}
