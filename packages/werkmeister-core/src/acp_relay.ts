/**
 * The ACP relay (spike): `werkmeister internal acp` sits between an ACP client (Zed,
 * Multicoder in VS Code) and an ACP agent (`claude-agent-acp` by default). It passes
 * every byte through untouched, so the person's editor still owns the session, and
 * reads a copy of the stream for one-line activity the daemon pushes to the UIs, and for the
 * conversation it keeps in memory (SW-1644).
 *
 * ACP is newline-delimited JSON-RPC over stdio (agentclientprotocol.com, protocol v1).
 * The reader only ever watches; it never writes to either side.
 */

import { spawn } from "node:child_process";
import * as path from "node:path";
import type { AcpEntry } from "./acp_conversation.js";
import { ConversationReader, type Fields, key, type Rpc, str } from "./acp_conversation_reader.js";
import { findWorkspaceRoot } from "./gate.js";

export type AcpActivityKind =
  | "prompt"
  | "tool"
  | "plan"
  | "message"
  | "thinking"
  | "needs-you"
  | "turn-end";

/** What one ACP session is doing, as one line for a workspace card. */
export interface AcpActivity {
  /** The workspace folder's name, or null when the session's cwd is in none. */
  workspace: string | null;
  sessionId: string;
  kind: AcpActivityKind;
  /** One line: `Edit src/a.ts`, `Plan 2 of 5 · Write the test`, `Needs you: Run npm test`. */
  text: string;
  /** Epoch milliseconds. */
  at: number;
}

export const ACP_ACTIVITY_KINDS: readonly AcpActivityKind[] = [
  "prompt",
  "tool",
  "plan",
  "message",
  "thinking",
  "needs-you",
  "turn-end",
];

const MAX_TEXT = 120;

const STOP_REASONS: Record<string, string> = {
  end_turn: "Finished its turn",
  cancelled: "Cancelled",
  refusal: "Refused the request",
  max_tokens: "Hit the token limit",
  max_turn_requests: "Hit the turn limit",
};

/** The workspace folder holding *dir*, by its `.werkmeister/`; null outside any. */
export function workspaceNameOf(dir: string): string | null {
  const root = findWorkspaceRoot(dir);
  return root ? path.basename(root) : null;
}

export interface AcpReaderOptions {
  /** Where the relay runs: the cwd of a session whose session/new names none. */
  cwd: string;
  emit: (activity: AcpActivity) => void;
  /** Takes the conversation of sessions in a workspace; left out, it is not read. */
  emitEntry?: (entry: AcpEntry) => void;
  now?: () => number;
  workspaceOf?: (dir: string) => string | null;
}

export interface AcpReader {
  /** One line the client sent the agent. */
  client(line: string): void;
  /** One line the agent sent the client. */
  agent(line: string): void;
  /** The agent exited: ends the turns it left open. */
  close(): void;
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT - 1)}…` : flat;
}

function parse(line: string): Rpc | null {
  if (!line.trim()) return null;
  try {
    const msg = JSON.parse(line) as unknown;
    return msg && typeof msg === "object" && !Array.isArray(msg) ? (msg as Rpc) : null;
  } catch {
    return null;
  }
}

/** `Plan 2 of 5 · Write the test`; null for an empty plan. */
function planLine(entries: unknown): string | null {
  const list = Array.isArray(entries) ? (entries as Fields[]) : [];
  if (!list.length) return null;
  const done = list.filter((e) => e?.["status"] === "completed").length;
  const current = str(list.find((e) => e?.["status"] === "in_progress")?.["content"]);
  return `Plan ${done} of ${list.length}${current ? ` · ${current}` : ""}`;
}

/** A Markdown checkbox line: `- [ ] Add tests`, `* [x] Refactor`. */
const CHECKBOX = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/gm;

/** `Plan 2 of 4 · Add tests` from a Markdown plan's checkboxes; null when it has none. */
function markdownPlanLine(content: unknown): string | null {
  const boxes = typeof content === "string" ? [...content.matchAll(CHECKBOX)] : [];
  if (!boxes.length) return null;
  const done = boxes.filter((b) => b[1] !== " ").length;
  const next = boxes.find((b) => b[1] === " ")?.[2]?.trim();
  return `Plan ${done} of ${boxes.length}${next ? ` · ${next}` : ""}`;
}

/** One ACP connection's state: which session each request and cwd belongs to. */
class AcpStreamReader implements AcpReader {
  /** Client request id → the cwd its session/new asked for. */
  private readonly pendingNew = new Map<string, string>();
  /** Client request id → the session its session/prompt drives. */
  private readonly pendingPrompt = new Map<string, string>();
  /** Client request id → the session its session/load replays. */
  private readonly pendingLoad = new Map<string, string>();
  /** Agent request id → the session asking permission. */
  private readonly pendingPermission = new Map<string, string>();
  private readonly sessionCwd = new Map<string, string>();
  private readonly toolTitles = new Map<string, string>();
  /** `<sessionId>\0<planId>` of each plan_update seen, so plan_removed reads only for those. */
  private readonly plans = new Set<string>();
  private readonly last = new Map<string, string>();
  private readonly workspaces = new Map<string, string | null>();
  private readonly now: () => number;
  private readonly workspaceOf: (dir: string) => string | null;
  private readonly conversation: ConversationReader | undefined;

  constructor(private readonly opts: AcpReaderOptions) {
    this.now = opts.now ?? Date.now;
    this.workspaceOf = opts.workspaceOf ?? workspaceNameOf;
    const { emitEntry } = opts;
    if (emitEntry)
      this.conversation = new ConversationReader((sessionId, body) => {
        const workspace = this.workspaceFor(sessionId);
        if (workspace) emitEntry({ workspace, sessionId, at: this.now(), ...body });
      });
  }

  client(line: string): void {
    const msg = parse(line);
    if (!msg) return;
    // First: it learns the cwd a loaded session's entries take their workspace from.
    this.clientActivity(msg);
    this.conversation?.client(msg);
  }

  agent(line: string): void {
    const msg = parse(line);
    if (!msg) return;
    this.agentActivity(msg);
    this.conversation?.agent(msg);
  }

  close(): void {
    this.conversation?.close();
  }

  private clientActivity(msg: Rpc): void {
    const id = key(msg.id);
    if (msg.method === undefined) {
      if (id) this.permissionAnswered(id);
      return;
    }
    const params = msg.params ?? {};
    const sessionId = str(params["sessionId"]);
    const cwd = str(params["cwd"]) ?? this.opts.cwd;
    if (msg.method === "session/new" && id) this.pendingNew.set(id, cwd);
    else if ((msg.method === "session/load" || msg.method === "session/resume") && sessionId) {
      this.sessionCwd.set(sessionId, cwd);
      if (msg.method === "session/load" && id) this.pendingLoad.set(id, sessionId);
    } else if (msg.method === "session/prompt" && id && sessionId) {
      this.pendingPrompt.set(id, sessionId);
      this.emit(sessionId, "prompt", "Working on a prompt");
    }
  }

  private agentActivity(msg: Rpc): void {
    const id = key(msg.id);
    const params = msg.params ?? {};
    const sessionId = str(params["sessionId"]);
    if (msg.method === "session/update") {
      const update = params["update"];
      if (sessionId && update && typeof update === "object")
        this.onUpdate(sessionId, update as Fields);
    } else if (msg.method === "session/request_permission" && id && sessionId) {
      this.permissionAsked(id, sessionId, params["toolCall"] as Fields | undefined);
    } else if (msg.method === "$/cancel_request") {
      // How the agent withdraws a permission request that was answered from remote control.
      const asked = key(params["requestId"] as Rpc["id"]);
      if (asked) this.permissionAnswered(asked);
    } else if (msg.method === undefined && id) {
      this.onResponse(id, msg);
    }
  }

  private permissionAsked(id: string, sessionId: string, toolCall: Fields | undefined): void {
    this.pendingPermission.set(id, sessionId);
    const toolId = str(toolCall?.["toolCallId"]);
    const title = str(toolCall?.["title"]) ?? (toolId && this.toolTitles.get(toolId));
    this.emit(sessionId, "needs-you", `Needs you: ${title || "a permission"}`);
  }

  private permissionAnswered(id: string): void {
    const sessionId = this.pendingPermission.get(id);
    if (!sessionId) return;
    this.pendingPermission.delete(id);
    this.emit(sessionId, "tool", "Permission answered");
  }

  private onResponse(id: string, msg: Rpc): void {
    if (this.pendingLoad.delete(id)) return;
    const cwd = this.pendingNew.get(id);
    if (cwd !== undefined) {
      this.pendingNew.delete(id);
      const sessionId = str(msg.result?.["sessionId"]);
      if (sessionId) this.sessionCwd.set(sessionId, cwd);
      return;
    }
    const sessionId = this.pendingPrompt.get(id);
    if (!sessionId) return;
    this.pendingPrompt.delete(id);
    const reason = str(msg.result?.["stopReason"]);
    const text =
      msg.error !== undefined
        ? "Turn failed"
        : ((reason && STOP_REASONS[reason]) ?? "Finished its turn");
    this.emit(sessionId, "turn-end", text);
  }

  /** A turn driven from remote control has no session/prompt of the client's, so no answer to end it. */
  private remoteTurn(sessionId: string): boolean {
    return ![...this.pendingPrompt.values()].includes(sessionId);
  }

  private onUpdate(sessionId: string, update: Fields): void {
    const toolId = str(update["toolCallId"]);
    const title = str(update["title"]);
    const known = toolId ? this.toolTitles.get(toolId) : undefined;
    if (toolId && title) this.toolTitles.set(toolId, title);
    switch (update["sessionUpdate"]) {
      case "tool_call":
        this.emit(sessionId, "tool", title ?? "Using a tool");
        return;
      case "tool_call_update":
        if (update["status"] === "failed")
          this.emit(
            sessionId,
            "tool",
            `Failed: ${(toolId && this.toolTitles.get(toolId)) ?? "a tool"}`,
          );
        // claude-agent-acp sends `Terminal` while the input streams, then the command once known.
        else if (title && title !== known) this.emit(sessionId, "tool", title);
        return;
      case "plan":
      case "plan_update":
      case "plan_removed":
        this.onPlan(sessionId, update);
        return;
      case "agent_message_chunk":
        this.emit(sessionId, "message", "Writing a reply");
        return;
      case "agent_thought_chunk":
        this.emit(sessionId, "thinking", "Thinking");
        return;
      case "user_message_chunk":
        if (this.remoteTurn(sessionId)) this.emit(sessionId, "prompt", "Working on a prompt");
        return;
      case "usage_update":
        // claude-agent-acp sends usage all through a turn, and the cost only once it is over.
        if (update["cost"] && this.remoteTurn(sessionId))
          this.emit(sessionId, "turn-end", "Finished its turn");
        return;
    }
  }

  /**
   * `plan` for a client that did not advertise `plan`; `plan_update` (items or Markdown) and
   * `plan_removed` for one that did, as Zed or Multicoder may (protocol v1, Plan operations).
   */
  private onPlan(sessionId: string, update: Fields): void {
    if (update["sessionUpdate"] === "plan") {
      const line = planLine(update["entries"]);
      if (line) this.emit(sessionId, "plan", line);
      return;
    }
    if (update["sessionUpdate"] === "plan_removed") {
      // The spec has clients ignore a planId they don't know; so does this.
      if (this.plans.delete(`${sessionId}\0${str(update["planId"])}`))
        this.emit(sessionId, "plan", "Dropped its plan");
      return;
    }
    const plan = (update["plan"] ?? {}) as Fields;
    const planId = str(plan["planId"]);
    if (planId) this.plans.add(`${sessionId}\0${planId}`);
    const line =
      plan["type"] === "items" ? planLine(plan["entries"]) : markdownPlanLine(plan["content"]);
    this.emit(sessionId, "plan", line ?? "Updated its plan");
  }

  private workspaceFor(sessionId: string): string | null {
    const cwd = this.sessionCwd.get(sessionId) ?? this.opts.cwd;
    if (!this.workspaces.has(cwd)) this.workspaces.set(cwd, this.workspaceOf(cwd));
    return this.workspaces.get(cwd) ?? null;
  }

  private emit(sessionId: string, kind: AcpActivityKind, text: string): void {
    // Until its load is answered, the agent replays the session's history: none of it happens now.
    if ([...this.pendingLoad.values()].includes(sessionId)) return;
    const line = oneLine(text);
    const seen = `${kind}\0${line}`;
    if (!line || this.last.get(sessionId) === seen) return;
    this.last.set(sessionId, seen);
    this.opts.emit({
      workspace: this.workspaceFor(sessionId),
      sessionId,
      kind,
      text: line,
      at: this.now(),
    });
  }
}

/**
 * Reads both directions of one ACP connection and emits an {@link AcpActivity} each time a
 * session's line changes. Repeats are dropped, so a stream of message chunks emits once.
 */
export function createAcpReader(opts: AcpReaderOptions): AcpReader {
  return new AcpStreamReader(opts);
}

/** Feeds *onLine* one line at a time from chunks that may split a line, or a UTF-8 character. */
export function splitLines(onLine: (line: string) => void): (chunk: Buffer | string) => void {
  const decoder = new TextDecoder();
  let buffer = "";
  return (chunk) => {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let end = buffer.indexOf("\n");
    while (end >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
      end = buffer.indexOf("\n");
    }
  };
}

export interface AcpRelayOptions {
  /** The ACP agent to run, e.g. `claude-agent-acp`. */
  command: string;
  args: string[];
  cwd: string;
  /** What the client writes: the relay's own stdin. */
  input: NodeJS.ReadableStream;
  /** Where the agent's messages go: the relay's own stdout, which must carry nothing else. */
  output: NodeJS.WritableStream;
  /** Diagnostics; never stdout. Defaults to process.stderr. */
  errorOut?: { write(text: string): unknown };
  env?: NodeJS.ProcessEnv;
  emit: (activity: AcpActivity) => void;
  /** As {@link AcpReaderOptions.emitEntry}. */
  emitEntry?: (entry: AcpEntry) => void;
  workspaceOf?: (dir: string) => string | null;
}

/**
 * Runs the agent and relays both directions byte for byte, reading a copy of each. Resolves
 * with the agent's exit code (127 when it could not start). The reader can never break the
 * relay: a line it cannot read is skipped, and a throw from *emit* or *emitEntry* is swallowed.
 */
export function runAcpRelay(opts: AcpRelayOptions): Promise<number> {
  const errorOut = opts.errorOut ?? process.stderr;
  const reader = createAcpReader({
    cwd: opts.cwd,
    workspaceOf: opts.workspaceOf,
    emitEntry: opts.emitEntry,
    emit: (a) => {
      try {
        opts.emit(a);
      } catch {
        // Watching is best-effort; the session itself must carry on.
      }
    },
  });
  const safe = (read: (line: string) => void) =>
    splitLines((line) => {
      try {
        read(line);
      } catch {
        // Same: a line the reader trips on is the reader's problem, never the session's.
      }
    });
  const fromClient = safe((l) => reader.client(l));
  const fromAgent = safe((l) => reader.agent(l));

  return new Promise((resolve) => {
    const child = spawn(opts.command, opts.args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ["pipe", "pipe", "inherit"],
    });
    const forward = (sig: NodeJS.Signals) => () => {
      if (!child.killed) child.kill(sig);
    };
    const signals = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map(
      (sig) => [sig, forward(sig)] as const,
    );
    for (const [sig, fn] of signals) process.on(sig, fn);
    const finish = (code: number) => {
      for (const [sig, fn] of signals) process.off(sig, fn);
      opts.input.unpipe(child.stdin);
      try {
        reader.close();
      } catch {
        // As above: the exit code must still reach the client.
      }
      resolve(code);
    };

    child.on("error", (e: NodeJS.ErrnoException) => {
      errorOut.write(
        e.code === "ENOENT"
          ? `werkmeister acp: '${opts.command}' was not found. Install it ` +
              "(npm install -g @agentclientprotocol/claude-agent-acp) or name another ACP agent " +
              "after --.\n"
          : `werkmeister acp: could not start '${opts.command}': ${e.message}\n`,
      );
      finish(127);
    });
    child.on("close", (code, signal) => {
      finish(code ?? (signal ? 128 + (signalNumber(signal) ?? 1) : 1));
    });

    // A client that hangs up mid-write must not crash the relay.
    child.stdin.on("error", () => {});
    opts.input.on("data", (c: Buffer | string) => fromClient(c));
    opts.input.pipe(child.stdin);
    child.stdout.on("data", (c: Buffer) => fromAgent(c));
    child.stdout.pipe(opts.output, { end: false });
  });
}

const SIGNAL_NUMBERS: Record<string, number> = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };
const signalNumber = (signal: NodeJS.Signals) => SIGNAL_NUMBERS[signal];
