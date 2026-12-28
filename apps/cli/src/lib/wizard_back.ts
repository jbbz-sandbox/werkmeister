/**
 * Esc goes back one question in the CLI wizards (SW-1532).
 *
 * `withBack` keeps a journal of what a wizard asked and looked up. Esc reruns the wizard's own
 * function from the top: entries before the question gone back to are answered from the journal with
 * output muted, so the code under it needs no notion of steps. That holds only while the same
 * answers lead to the same questions, so slow or changing lookups go through `remember` and steps
 * that take effect through `commit`. Outside `withBack` every function here just runs its callback.
 */

import { Colors, warn } from "./config.js";

type Entry =
  | { kind: "ask"; label: string; value: unknown }
  | { kind: "memo"; label: string; value?: unknown; error?: unknown }
  | { kind: "done"; label: string; value: unknown };

interface Session {
  journal: Entry[];
  /** The next entry this run reaches. */
  pos: number;
  /** Entries before this one replay; the question at it is asked live. */
  liveFrom: number;
}

/** What `ask` hands a prompt: the earlier answer to offer, and Inquirer's extra config and context. */
export interface AskContext<T> {
  previous?: T;
  look: { theme?: { style: { message: (text: string, status: string) => string } } };
  cancel?: { signal: AbortSignal };
}

const GO_BACK = Symbol("go back");
let session: Session | null = null;
let unmute = (): void => {};

function mute(): void {
  const streams = [process.stdout, process.stderr];
  const writes = streams.map((s) => s.write);
  for (const s of streams) {
    s.write = ((_chunk: unknown, encoding?: unknown, done?: unknown) => {
      const callback = typeof encoding === "function" ? encoding : done;
      if (typeof callback === "function") callback();
      return true;
    }) as typeof s.write;
  }
  unmute = () => {
    streams.forEach((s, i) => {
      s.write = writes[i];
    });
    unmute = () => {};
  };
}

/** Run a wizard whose questions can be gone back through. Inside another one it joins it. */
export async function withBack<T>(fn: () => Promise<T>): Promise<T> {
  if (session) return fn();
  session = { journal: [], pos: 0, liveFrom: 0 };
  try {
    for (;;) {
      session.pos = 0;
      try {
        return await fn();
      } catch (e) {
        if (e !== GO_BACK) throw e;
        mute();
      }
    }
  } finally {
    unmute();
    session = null;
  }
}

/** The entry this run is at. One that isn't *label* means the run took another path: drop the rest. */
function entryAt(s: Session, kind: "ask" | "memo", label: string): Entry | undefined {
  const entry = s.journal[s.pos];
  if (entry?.kind === kind && entry.label === label) return entry;
  s.journal.length = Math.min(s.journal.length, s.pos);
  unmute();
  return undefined;
}

/** Ask one question. *prompt* offers `previous` as its default and rejects when `cancel` fires. */
export async function ask<T>(
  label: string,
  prompt: (context: AskContext<T>) => Promise<T>,
): Promise<T> {
  const s = session;
  if (!s) return prompt({ look: {} });
  const saved = entryAt(s, "ask", label) as { value: T } | undefined;
  const at = s.pos++;
  if (saved && at < s.liveFrom) return saved.value;
  unmute();

  // The stop before this question: an earlier one, or a step that took effect.
  const stops = s.journal.slice(0, at).map((e) => e.kind !== "memo");
  const before = stops.lastIndexOf(true);
  for (;;) {
    const controller = new AbortController();
    const onKey = (_text: unknown, key?: { name?: string }) => {
      if (key?.name === "escape") controller.abort();
    };
    if (before >= 0) process.stdin.on("keypress", onKey);
    try {
      const value = await prompt({
        previous: saved?.value,
        look:
          before < 0
            ? {}
            : {
                theme: {
                  style: {
                    message: (text, status) =>
                      `${Colors.BOLD}${text}${Colors.RESET}` +
                      (status === "done" ? "" : ` ${Colors.DIM}(Esc: back)${Colors.RESET}`),
                  },
                },
              },
        cancel: { signal: controller.signal },
      });
      // The same answer keeps the later ones as defaults; another one makes them stale.
      if (!saved || saved.value !== value) s.journal.length = at;
      s.journal[at] = { kind: "ask", label, value };
      return value;
    } catch (e) {
      if (!controller.signal.aborted) throw e;
      const target = s.journal[before];
      if (target.kind === "ask") {
        s.liveFrom = before;
        throw GO_BACK;
      }
      warn(`Can't go back past ${target.label}.`);
    } finally {
      process.stdin.off("keypress", onKey);
    }
  }
}

/** Call before asking; the function it returns drops every answer given since, so Esc skips them. */
export function checkpoint(): () => void {
  const s = session;
  const at = s?.pos ?? 0;
  return () => {
    if (!s) return;
    s.journal.length = at;
    s.pos = at;
  };
}

/** A lookup that is not repeated on the way back to an earlier question. A failure is kept too. */
export async function remember<T>(label: string, fn: () => T | Promise<T>): Promise<T> {
  const s = session;
  if (!s) return fn();
  let entry = entryAt(s, "memo", label) as { value?: T; error?: unknown } | undefined;
  const at = s.pos++;
  if (!entry) {
    try {
      entry = { value: await fn() };
    } catch (error) {
      entry = { error };
    }
    s.journal[at] = { kind: "memo", label, ...entry };
  }
  if ("error" in entry) throw entry.error;
  return entry.value as T;
}

/**
 * A step that takes effect, with any questions it asks: once it has succeeded Esc can't go back past
 * it, and it never runs again. A null result means nothing took effect.
 */
export async function commit<T>(label: string, fn: () => T | Promise<T>): Promise<T> {
  const s = session;
  if (!s) return fn();
  const at = s.pos;
  const saved = s.journal[at];
  if (saved?.kind === "done" && saved.label === label) {
    s.pos++;
    return saved.value as T;
  }
  const value = await fn();
  if (value !== null) {
    s.journal.length = at;
    s.journal[at] = { kind: "done", label, value };
    s.pos = at + 1;
  }
  return value;
}
