/**
 * The conversation of a relayed ACP session, as the relay sends it and the daemon keeps it
 * (SW-1644). In memory only: nothing here may be written to disk or to a log.
 *
 * Imports nothing: daemon_client.ts, which the VS Code extension bundles, uses it.
 */

export type AcpRole = "user" | "assistant";
export type AcpToolStatus = "pending" | "in_progress" | "completed" | "failed";

/** What one entry says; `id` is the message's, the tool call's or the permission request's. */
export type AcpEntryBody = { id: string } & (
  | { type: "message"; role: AcpRole; text: string }
  | { type: "tool"; title: string; status: AcpToolStatus }
  | {
      type: "permission";
      toolCallId?: string;
      title: string;
      options: { optionId: string; name: string; kind: string }[];
      /** Absent while the person has not answered. */
      outcome?: { outcome: "cancelled" } | { outcome: "selected"; optionId: string };
    }
  /** The agent stopped working on a prompt, or a loaded session finished replaying. */
  | { type: "turn-end"; reason: "finished" | "cancelled" | "failed" }
  /** The session was loaded again: forget what came before, the agent replays it. */
  | { type: "reset" }
);

/** `at` is epoch milliseconds. */
export type AcpEntry = { workspace: string; sessionId: string; at: number } & AcpEntryBody;

/** Characters in one message entry; a longer message is several entries with one id. */
export const ACP_TEXT_MAX = 8192;
export const ACP_TITLE_MAX = 2000;
/** Longest id, option name or option kind. */
export const ACP_ID_MAX = 200;
export const ACP_OPTIONS_MAX = 20;
export const ACP_SESSION_MAX_BYTES = 512 * 1024;

export const acpEntryBytes = (entry: AcpEntry): number => Buffer.byteLength(JSON.stringify(entry));

/** Entries in order, the oldest dropped once their JSON passes *maxBytes*. */
export class AcpHistory {
  private list: AcpEntry[] = [];
  private total = 0;

  constructor(private readonly maxBytes = ACP_SESSION_MAX_BYTES) {}

  get entries(): readonly AcpEntry[] {
    return this.list;
  }

  get bytes(): number {
    return this.total;
  }

  /**
   * Joins a message chunk to the message it continues; replaces a tool call or permission request
   * in place; a reset drops its session's entries and is not kept itself.
   */
  add(entry: AcpEntry): void {
    if (entry.type === "reset") {
      this.list = this.list.filter((e) => e.sessionId !== entry.sessionId);
      this.total = this.list.reduce((sum, e) => sum + acpEntryBytes(e), 0);
      return;
    }
    const { at, next } = this.fold(entry);
    if (at < 0) this.list.push(next);
    else {
      this.total -= acpEntryBytes(this.list[at]);
      this.list[at] = next;
    }
    this.total += acpEntryBytes(next);
    while (this.total > this.maxBytes) this.total -= acpEntryBytes(this.list.shift() as AcpEntry);
  }

  private fold(entry: AcpEntry): { at: number; next: AcpEntry } {
    if (entry.type !== "message") {
      const at = this.list.findIndex(
        (e) => e.type === entry.type && e.id === entry.id && e.sessionId === entry.sessionId,
      );
      return { at, next: entry };
    }
    const last = this.list.at(-1);
    if (
      last?.type === "message" &&
      last.id === entry.id &&
      last.role === entry.role &&
      last.sessionId === entry.sessionId &&
      last.text.length + entry.text.length <= ACP_TEXT_MAX
    )
      return { at: this.list.length - 1, next: { ...last, text: last.text + entry.text } };
    return { at: -1, next: entry };
  }
}
