/**
 * A read-only Agent Host Protocol host at `/ahp` (SW-1645): VS Code's Agents window, or any other AHP
 * client, lists the relayed ACP sessions and follows them live. It serves what the ACP hub holds.
 * Conversation text and the token must never reach a file or a log, so nothing here logs.
 */

import { type IncomingMessage, type Server, STATUS_CODES } from "node:http";
import type { Duplex } from "node:stream";
import {
  ActionType,
  AhpErrorCodes,
  type ChatAction,
  type ChatState,
  chatReducer,
  JsonRpcErrorCodes,
  negotiateProtocolVersion,
  ReconnectResultType,
  type RootState,
  SessionStatus,
  type SessionSummary,
  type Snapshot,
  type StateAction,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@microsoft/agent-host-protocol";
import type { AcpEntry } from "werkmeister-core/acp_conversation";
import type { AcpActivity } from "werkmeister-core/acp_relay";
import { type WebSocket, WebSocketServer } from "ws";
import type { AcpHub } from "./acp_hub.js";
import { actionsFor, iso } from "./ahp_chat.js";
import { metaOf } from "./ahp_meta.js";
import {
  CHAT,
  chatSummaryOf,
  keyOf,
  PROVIDER,
  SESSION,
  type SessionRecord,
  sessionOf,
  statusOf,
  summaryOf,
  titleOf,
  track,
} from "./ahp_session.js";
import { type AhpScope, ahpScopeOf } from "./lib/token.js";

const ROOT = "ahp-root://";
/** As many as the hub keeps activity lines for. */
const MAX_SESSIONS = 200;
const MAX_MESSAGE_BYTES = 1024 * 1024;

const ROOT_STATE: RootState = {
  agents: [
    {
      provider: PROVIDER,
      displayName: "Werkmeister",
      description: "ACP sessions relayed by werkmeister, read-only",
      models: [],
    },
  ],
};

type Fields = Record<string, unknown>;
const fieldsOf = (v: unknown): Fields =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : {};

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

interface Client {
  socket: WebSocket;
  header: string;
  scope: AhpScope;
  id: string;
  channels: Set<string>;
}

const mayRead = (scope: AhpScope, workspace: string): boolean =>
  scope.scope === "ahp" || scope.name === workspace;

function refuse(socket: Duplex, status: number): void {
  socket.once("finish", () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

/** Who an upgrade request is from, or the status that refuses it. */
function admit(req: IncomingMessage): { header: string; scope: AhpScope } | number {
  let url: URL;
  try {
    url = new URL(req.url ?? "", "http://daemon");
  } catch {
    // `//` is one that throws, and anyone can send it.
    return 400;
  }
  if (url.pathname !== "/ahp") return 404;
  const { origin, authorization } = req.headers;
  if (origin !== undefined && !origin.startsWith("vscode-file://")) return 403;
  // VS Code can send its token in the address only.
  const header = authorization ?? `Bearer ${url.searchParams.get("tkn") ?? ""}`;
  const scope = ahpScopeOf(header);
  return scope ? { header, scope } : 401;
}

interface HostOptions {
  server: Server;
  hub: AcpHub;
  /** How often tokens, branches and pull requests are read again. */
  tickMs: number;
  /** Bytes a client may leave unread before it is cut off. */
  backlogMax: number;
}

export const attachAhpHost = (opts: HostOptions): { close(): void } => new AhpHost(opts);

class AhpHost {
  private readonly clients = new Set<Client>();
  // Insertion order is age: delete-then-set keeps the quietest session first.
  private readonly records = new Map<string, SessionRecord>();
  // shortcut: an open chat grows past the hub's 512 kB until its last client leaves; cap its turns if one is ever left open for days.
  private readonly chats = new Map<string, ChatState>();
  // From the clock, so the numbers still go up after a restart.
  private seq = Date.now();
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  private readonly tick: NodeJS.Timeout;
  private readonly leave: Array<() => void>;

  constructor(private readonly opts: HostOptions) {
    this.tick = setInterval(() => this.recheck(), opts.tickMs);
    this.leave = [
      opts.hub.subscribe((a) => this.onActivity(a)),
      opts.hub.subscribeEntries((e) => this.onEntry(e)),
    ];
    opts.server.on("upgrade", this.onUpgrade);
    // Else a plain request that offers HTTP/2 (`Upgrade: h2c`, as `curl --http2` does) lands in onUpgrade, not in its route.
    // Assigned untyped, as @types/node 22 lacks it.
    // shortcut: Node before 22.21 ignores this, so such a request gets 404 there; drop this line when engines reaches 22.21.
    Object.assign(opts.server, {
      shouldUpgradeCallback: (req: IncomingMessage) =>
        req.headers.upgrade?.toLowerCase() === "websocket",
    });
  }

  close(): void {
    clearInterval(this.tick);
    for (const stop of this.leave) stop();
    this.opts.server.off("upgrade", this.onUpgrade);
    for (const { socket } of this.clients) socket.terminate();
  }

  // --- connections ---

  private readonly onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    // First: a reset on a refused socket would otherwise end the daemon.
    socket.on("error", () => {});
    const admitted = admit(req);
    if (typeof admitted === "number") {
      refuse(socket, admitted);
      return;
    }
    this.sockets.handleUpgrade(req, socket, head, (ws) => {
      const client: Client = { ...admitted, socket: ws, id: "", channels: new Set() };
      // Also what a message over the limit raises; ws closes the connection itself.
      ws.on("error", () => {});
      ws.on("close", () => {
        this.clients.delete(client);
        this.dropUnreadChats();
      });
      ws.on("message", (data) => {
        if (ws.readyState === ws.OPEN) this.onMessage(client, String(data));
      });
      this.clients.add(client);
      this.refreshMeta();
    });
  };

  private recheck(): void {
    if (!this.clients.size) return;
    for (const { header, scope, socket } of this.clients)
      if (JSON.stringify(ahpScopeOf(header)) !== JSON.stringify(scope)) socket.terminate();
    this.refreshMeta();
  }

  private send({ socket }: Client, message: Fields): void {
    if (socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount > this.opts.backlogMax) socket.terminate();
    else socket.send(JSON.stringify({ jsonrpc: "2.0", ...message }));
  }

  private publish(channel: string, workspace: string, message: Fields): void {
    for (const c of this.clients)
      if (c.channels.has(channel) && mayRead(c.scope, workspace)) this.send(c, message);
  }

  private act(channel: string, { workspace }: SessionRecord, action: StateAction): void {
    const params = { channel, action, serverSeq: ++this.seq };
    this.publish(channel, workspace, { method: "action", params });
  }

  private announce(method: string, { workspace }: SessionRecord, params: Fields): void {
    this.publish(ROOT, workspace, { method, params: { channel: ROOT, ...params } });
  }

  // --- sessions and their chats ---

  private summaryChanged(rec: SessionRecord, changes: Partial<SessionSummary>): void {
    this.announce("root/sessionSummaryChanged", rec, {
      session: SESSION + rec.key,
      changes: { ...changes, modifiedAt: rec.modifiedAt },
    });
  }

  private onEntry(entry: AcpEntry): void {
    const key = keyOf(entry.workspace, entry.sessionId);
    const known = this.records.get(key);
    // Neither says anything, so a session known only by one would open as an empty chat.
    if (!known && (entry.type === "reset" || entry.type === "turn-end")) return;
    const rec = known ?? this.newRecord(key, entry);
    const title = titleOf(rec);
    const status = statusOf(rec);
    track(rec, entry);
    this.records.delete(key);
    this.records.set(key, rec);
    const [quietest] = this.records.values();
    if (this.records.size > MAX_SESSIONS) this.remove(quietest);

    this.updateChat(rec, entry);
    if (!known) this.announce("root/sessionAdded", rec, { summary: summaryOf(rec) });
    else if (title !== titleOf(rec) || status !== statusOf(rec)) this.headingChanged(rec);
  }

  private newRecord(key: string, { workspace, sessionId, at }: AcpEntry): SessionRecord {
    // Activity lines are published before the entries they came with.
    const last = this.opts.hub
      .snapshot()
      .find((a) => a.workspace === workspace && a.sessionId === sessionId);
    return {
      key,
      workspace,
      sessionId,
      createdAt: iso(at),
      modifiedAt: iso(at),
      activity: last?.text,
      asking: new Set(),
      turn: "running",
      meta: metaOf(workspace),
    };
  }

  private headingChanged(rec: SessionRecord): void {
    const title = titleOf(rec);
    const status = statusOf(rec);
    this.act(SESSION + rec.key, rec, { type: ActionType.SessionTitleChanged, title });
    this.act(SESSION + rec.key, rec, {
      type: ActionType.SessionChatUpdated,
      chat: CHAT + rec.key,
      changes: { title, status, modifiedAt: rec.modifiedAt },
    });
    this.summaryChanged(rec, { title, status, chats: [chatSummaryOf(rec)] });
  }

  private onActivity({ workspace, sessionId, text }: AcpActivity): void {
    const rec = workspace === null ? undefined : this.records.get(keyOf(workspace, sessionId));
    if (!rec || rec.activity === text) return;
    rec.activity = text;
    this.act(SESSION + rec.key, rec, { type: ActionType.SessionActivityChanged, activity: text });
    this.summaryChanged(rec, { activity: text });
  }

  private refreshMeta(): void {
    const fresh = new Map<string, Fields>();
    for (const rec of this.records.values()) {
      const meta = fresh.get(rec.workspace) ?? metaOf(rec.workspace);
      fresh.set(rec.workspace, meta);
      if (JSON.stringify(meta) === JSON.stringify(rec.meta)) continue;
      rec.meta = meta;
      this.act(SESSION + rec.key, rec, { type: ActionType.SessionMetaChanged, _meta: meta });
      this.summaryChanged(rec, { _meta: meta });
    }
  }

  private remove(rec: SessionRecord): void {
    this.records.delete(rec.key);
    this.chats.delete(rec.key);
    this.announce("root/sessionRemoved", rec, { session: SESSION + rec.key });
    for (const { channels } of this.clients) {
      channels.delete(SESSION + rec.key);
      channels.delete(CHAT + rec.key);
    }
  }

  private updateChat(rec: SessionRecord, entry: AcpEntry): void {
    const chat = this.chats.get(rec.key);
    if (!chat) return;
    const actions = actionsFor(chat, entry);
    this.chats.set(rec.key, fold(chat, actions));
    for (const action of actions) this.act(CHAT + rec.key, rec, action);
  }

  private chatOf(rec: SessionRecord): ChatState {
    const open = this.chats.get(rec.key);
    if (open) return open;
    const held = this.opts.hub
      .conversations()
      .find((c) => c.workspace === rec.workspace && c.sessionId === rec.sessionId);
    const empty: ChatState = {
      ...chatSummaryOf(rec),
      status: SessionStatus.Idle,
      modifiedAt: rec.modifiedAt,
      turns: [],
    };
    const chat = (held?.entries ?? []).reduce((s, e) => fold(s, actionsFor(s, e)), empty);
    this.chats.set(rec.key, chat);
    return chat;
  }

  private dropUnreadChats(): void {
    for (const key of this.chats.keys())
      if (![...this.clients].some((c) => c.channels.has(CHAT + key))) this.chats.delete(key);
  }

  // --- requests ---

  private snapshotOf({ scope }: Client, channel: unknown): Snapshot {
    const fromSeq = this.seq;
    if (channel === ROOT) return { resource: ROOT, state: ROOT_STATE, fromSeq };
    const [, prefix, key] = /^(ahp-session:\/|ahp-chat:\/)(\w+)$/.exec(String(channel)) ?? [];
    const rec = this.records.get(key);
    if (!rec || !mayRead(scope, rec.workspace))
      throw new RpcError(AhpErrorCodes.NotFound, "Not found");
    return prefix === SESSION
      ? { resource: SESSION + key, state: sessionOf(rec), fromSeq }
      : { resource: CHAT + key, state: { ...this.chatOf(rec), title: titleOf(rec) }, fromSeq };
  }

  private subscribe(client: Client, channel: unknown): Snapshot {
    const snapshot = this.snapshotOf(client, channel);
    client.channels.add(snapshot.resource);
    return snapshot;
  }

  /** Those the client may see. The others are left out: a session can be gone by now. */
  private subscribeAll(client: Client, channels: unknown): Snapshot[] {
    // Each once: a small request naming one large chat many times would get a reply that fills memory.
    const wanted = new Set((Array.isArray(channels) ? channels : []).map(String));
    return [...wanted].flatMap((channel) => {
      try {
        return this.subscribe(client, channel);
      } catch (e) {
        if (e instanceof RpcError) return [];
        throw e;
      }
    });
  }

  private initialize(client: Client, params: Fields): Fields {
    const offered = params["protocolVersions"];
    let protocolVersion: string | undefined;
    try {
      protocolVersion = negotiateProtocolVersion(Array.isArray(offered) ? offered : []);
    } catch {
      // A version that is not x.y.z: none that this host speaks.
    }
    if (!protocolVersion)
      throw new RpcError(AhpErrorCodes.UnsupportedProtocolVersion, "Unsupported protocol version", {
        supportedVersions: SUPPORTED_PROTOCOL_VERSIONS,
      });
    client.id = String(params["clientId"] ?? "");
    const snapshots = this.subscribeAll(client, params["initialSubscriptions"]);
    return { protocolVersion, serverSeq: this.seq, serverInfo: { name: PROVIDER }, snapshots };
  }

  private answer(client: Client, method: unknown, params: Fields): unknown {
    switch (method) {
      case "initialize":
        return this.initialize(client, params);
      case "reconnect":
        client.id = String(params["clientId"] ?? "");
        return {
          type: ReconnectResultType.Snapshot,
          snapshots: this.subscribeAll(client, params["subscriptions"]),
        };
      case "subscribe":
        return { snapshot: this.subscribe(client, params["channel"]) };
      case "listSessions": {
        const visible = [...this.records.values()].filter((r) =>
          mayRead(client.scope, r.workspace),
        );
        return { items: visible.map(summaryOf) };
      }
      case "ping":
        return null;
      case "authenticate":
        return {};
      default:
        throw new RpcError(JsonRpcErrorCodes.MethodNotFound, "Method not found");
    }
  }

  private notified(client: Client, method: unknown, params: Fields): void {
    if (method === "unsubscribe") {
      client.channels.delete(String(params["channel"]));
      this.dropUnreadChats();
    } else if (method === "dispatchAction")
      this.send(client, {
        method: "action",
        params: {
          channel: params["channel"],
          action: params["action"],
          serverSeq: ++this.seq,
          origin: { clientId: client.id, clientSeq: params["clientSeq"] },
          rejectionReason: "This host is read-only",
        },
      });
  }

  private onMessage(client: Client, text: string): void {
    let message: Fields;
    try {
      message = fieldsOf(JSON.parse(text));
    } catch {
      const error = { code: JsonRpcErrorCodes.ParseError, message: "Parse error" };
      this.send(client, { id: null, error });
      return;
    }
    const { id, method } = message;
    // No method: an answer, and this host asks nothing.
    if (method === undefined) return;
    // An id is echoed back, and a deeply nested one overflows JSON.stringify, in the catch below too.
    if (id !== undefined && id !== null && typeof id !== "string" && typeof id !== "number") {
      const error = { code: JsonRpcErrorCodes.InvalidRequest, message: "Invalid request" };
      this.send(client, { id: null, error });
      return;
    }
    const params = fieldsOf(message["params"]);
    // Around notifications too: `String()` of a parsed object can throw, and that would end the daemon.
    try {
      if (id === undefined) this.notified(client, method, params);
      else this.send(client, { id, result: this.answer(client, method, params) });
    } catch (e) {
      if (id === undefined) return;
      const { code, message, data } =
        e instanceof RpcError ? e : new RpcError(JsonRpcErrorCodes.InternalError, "Internal error");
      this.send(client, { id, error: { code, message, data } });
    }
  }
}

const fold = (state: ChatState, actions: ChatAction[]): ChatState =>
  actions.reduce((s, action) => chatReducer(s, action), state);
