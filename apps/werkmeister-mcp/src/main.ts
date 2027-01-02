/**
 * The one werkmeister MCP server (SW-48): every tool, on every transport.
 *
 *   node dist/main.js            # Streamable HTTP on PORT (default 3002): the host daemon
 *   node dist/proxy.js           # stdio, per session: a thin proxy to the daemon (SW-344)
 *
 * The dashboard imports {@link createServer} for its browser page's `/api/tool`
 * from server.ts, never from here: bundled, this module starts the daemon.
 *
 * Over HTTP this is also the host daemon (SW-184): `/api/tool` and
 * `/api/logs/stream` serve the thin clients (the VS Code extension, the CLI's
 * SessionEnd stop), and a per-workspace token narrows `/mcp` to one workspace.
 *
 * This server holds the privilege a container is denied: it runs on the host,
 * with the host's Docker daemon, and exposes only the verbs. Everything that
 * keeps that honest lives below — the bind, the Origin refusal, and the bearer
 * token.
 */

import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AcpActivity } from "werkmeister-core/acp_relay";
import { composeLogsStream } from "werkmeister-core/compose";
import {
  BUILD_HEADER,
  buildOf,
  DEFAULT_DAEMON_PORT,
  STREAM_HEADER,
} from "werkmeister-core/daemon_client";
import { SandboxError } from "werkmeister-core/errors";
import {
  brokerSessions,
  githubIngestBrokerConfig,
  githubIngestConfig,
} from "werkmeister-core/github_ingest";
import { createLogger } from "werkmeister-core/logger";
import { watchPrs } from "werkmeister-core/pr_lifecycle";
import { ownScheduler } from "werkmeister-core/scheduler_client";
import { readQueue } from "werkmeister-core/scheduler_state";
import { DAEMON_LABEL, DAEMON_SUPERVISOR_ENV } from "werkmeister-core/web_servers";
import { activitiesOf, createAcpHub, entriesOf } from "./acp_hub.js";
import { attachAhpHost } from "./ahp_host.js";
import { createEventHub } from "./event_hub.js";
import { sqsBrokerSource, sqsSource, startGithubIngest } from "./github_ingest.js";
import { resolveFeature, SCOPE_HEADER } from "./lib/feature.js";
import { restartGuard } from "./lib/self_restart.js";
import { readOrCreateToken, type Scope, scopeOf } from "./lib/token.js";
import { createPrEvents } from "./pr_events.js";
import { startSchedulerTimers } from "./scheduler_timers.js";
import { connectInMemoryClient, createServer } from "./server.js";
import { watchWorkspaces } from "./workspace_watch.js";

export { connectInMemoryClient, createServer };

/** SW-404: the daemon's diagnostics, in the machine log; launchd's mcp-server.log keeps its lifecycle notices and crash traces. */
const daemonLog = createLogger({ app: "daemon", pid: process.pid, version: pkgVersion() });

function pkgVersion(): string | undefined {
  try {
    return JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  } catch {
    return undefined;
  }
}
const scopeOfReq = (res: Response): Scope => res.locals["scope"] as Scope;
// Test knob; the default stays well under undici's 300 s bodyTimeout.
const HEARTBEAT_MS = Number(process.env.WERKMEISTER_DAEMON_HEARTBEAT_MS) || 60_000;
// Twice what the hub keeps, so a full first snapshot never trips it. Test knob.
const ACP_BACKLOG_MAX = Number(process.env.WERKMEISTER_DAEMON_ACP_BACKLOG) || 64 * 1024 * 1024;

/**
 * Replace whatever scope header the client sent with the daemon's own. Both
 * views: Express reads `headers`, while the SDK's transport rebuilds the
 * request (via @hono/node-server) from `rawHeaders`, and that copy is what
 * reaches a tool's `requestInfo`.
 */
function setScopeHeader(req: Request, name: string | undefined): void {
  delete req.headers[SCOPE_HEADER];
  const raw: string[] = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i].toLowerCase() !== SCOPE_HEADER) {
      raw.push(req.rawHeaders[i], req.rawHeaders[i + 1]);
    }
  }
  if (name !== undefined) {
    req.headers[SCOPE_HEADER] = name;
    raw.push(SCOPE_HEADER, name);
  }
  req.rawHeaders = raw;
}

function textOf(result: CallToolResult): string {
  return result.content
    .filter((c): c is { type: "text"; text: string } => c.type === "text")
    .map((c) => c.text)
    .join("\n");
}

async function startHttp(): Promise<void> {
  // This process is the host daemon: it runs the scheduler, every other process asks it (SW-185).
  ownScheduler();
  const live = createEventHub({
    onError: (err) => daemonLog.error({ err }, "an event source failed to start"),
  });
  const port = parseInt(
    process.env.PORT ?? process.env.WERKMEISTER_MCP_PORT ?? String(DEFAULT_DAEMON_PORT),
    10,
  );
  // Loopback by default. HOST=0.0.0.0 is the container case: the container
  // network is the isolation boundary and Docker's published port is the only
  // way in. The token below is required on either bind (SW-631).
  const host = process.env.HOST ?? "127.0.0.1";
  const token = readOrCreateToken();
  // On a loopback bind the SDK accepts only localhost Host headers, but a container's call to
  // host.docker.internal reaches it too (SW-631) and must get the token check, not a 403 (SW-679).
  const app = createMcpExpressApp(
    ["127.0.0.1", "localhost", "::1"].includes(host)
      ? { host, allowedHosts: ["127.0.0.1", "localhost", "[::1]", "host.docker.internal"] }
      : { host },
  );
  const guard = restartGuard({
    entry: fs.realpathSync(process.argv[1]),
    build: buildOf,
    queued: () => readQueue().length,
    // launchd sets XPC_SERVICE_NAME to the job label, and the systemd unit sets the supervisor
    // marker; a PID-file daemon has nothing to restart it.
    exit:
      process.env.XPC_SERVICE_NAME === DAEMON_LABEL ||
      process.env[DAEMON_SUPERVISOR_ENV] === "systemd"
        ? () => {
            httpServer.close(() => process.exit(0));
            // close() would wait forever on uncounted log follows, and on WebSockets, which the next line skips.
            httpServer.closeAllConnections();
            ahp.close();
          }
        : undefined,
    log: (msg) => console.error(`[werkmeister-mcp] ${msg}`),
  });
  setInterval(() => guard.check(), 5000).unref();
  startSchedulerTimers(guard, (err) => daemonLog.error({ err }, "checking the wave starts failed"));
  live.source(() => watchWorkspaces(live));

  // Lifecycle notices stay on stderr, launchd's mcp-server.log: the daemon logs at error, which would drop them.
  const log = (msg: string) => console.error(`[werkmeister-mcp] ${msg}`);
  const ingest = githubIngestConfig();
  const broker = githubIngestBrokerConfig();
  const prEvents = createPrEvents(live, { log });
  let events: ReturnType<typeof startGithubIngest> | undefined;
  if (broker) {
    // With broker_url set the key pair is ignored (SW-1382).
    try {
      events = startGithubIngest(await sqsBrokerSource(brokerSessions(broker)), {
        watch: (opts) => watchPrs(opts),
        track: (work) => guard.track(work),
        log,
        ...prEvents,
      });
      log(`github ingest: polling via broker ${broker.brokerUrl}`);
    } catch (e) {
      log(`github ingest: off, could not start: ${(e as Error).message}`);
    }
  } else if (ingest) {
    // Ingest is optional: a missing SDK must never keep the daemon from serving.
    try {
      events = startGithubIngest(await sqsSource(ingest), {
        watch: (opts) => watchPrs(opts),
        track: (work) => guard.track(work),
        log,
        ...prEvents,
      });
      log(`github ingest: polling ${ingest.queueUrl}`);
    } catch (e) {
      log(`github ingest: off, could not start: ${(e as Error).message}`);
    }
  } else log("github ingest: off (no github_ingest block in ~/.werkmeister/config.yaml)");

  // No browser UI here, so any Origin at all is a browser reaching a server
  // that has none. Refusing outright is both less code than an allowlist and
  // strictly safer; same-origin and non-browser clients send no Origin.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.headers.origin !== undefined) {
      res.status(403).end();
      return;
    }
    next();
  });

  // One predicate, one place. Ahead of the routes so nothing is reachable
  // without it, and after the Origin check so a browser gets no 401 oracle.
  // The scope header is the daemon's to set: a client's own value never survives.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const scope = scopeOf(req.headers.authorization, token);
    if (scope === null) {
      res.status(401).end();
      return;
    }
    setScopeHeader(req, scope.scope === "workspace" ? scope.name : undefined);
    res.locals["scope"] = scope;
    if (guard.loaded) res.setHeader(BUILD_HEADER, guard.loaded);
    // A CLI that sees another build on disk is a cue not to wait for the next poll;
    // checked once this response is done, so the exit can't cut the request carrying it.
    const sent = req.headers[BUILD_HEADER];
    if (sent && sent !== guard.loaded) res.on("close", () => guard.check());
    next();
  });

  app.get("/api/status", (_req: Request, res: Response) => {
    res.json({
      pid: process.pid,
      ...guard.status(),
      receivingEvents: events?.receiving() ?? false,
    });
  });

  // Stateless /mcp has nothing to push, and a client's standalone SSE GET would stay open for
  // the whole session, counted in flight below, so no build restart could ever go idle (SW-344).
  // 405 is the spec's "no stream here"; the SDK client then stops asking.
  app.get("/mcp", (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").end();
  });

  // Calls the restart must wait for. Log follows are left out: one can stay open for hours.
  app.use(["/api/tool", "/mcp"], (_req: Request, res: Response, next: NextFunction) => {
    void guard.track(
      () =>
        new Promise<void>((done) => {
          res.on("close", () => done());
          next();
        }),
    );
  });

  // Host thin clients (VS Code, the SessionEnd stop): plain JSON instead of the
  // MCP handshake on every 5 s poll. One long-lived in-process client; its calls
  // carry no headers, so this route is machine-token only.
  const toolClient = connectInMemoryClient(createServer({ scheduler: true }), "werkmeister-daemon");
  app.post("/api/tool", express.json({ limit: "1mb" }), async (req: Request, res: Response) => {
    if (scopeOfReq(res).scope !== "machine") {
      res.status(403).json({ error: "/api/tool needs the machine token", code: "SCOPE" });
      return;
    }
    const { name, arguments: args } = (req.body ?? {}) as {
      name?: string;
      arguments?: Record<string, unknown>;
    };
    if (!name) {
      res.status(400).json({ error: "missing tool name", code: "ARGS" });
      return;
    }
    // SW-700: undici (behind the client's fetch) drops a response with no headers, or a body
    // silent, for 300 s, and a grant can run 15 min. A client that asks gets headers now,
    // a space a minute, and the status in the body; any other client gets status codes.
    const streamed = req.headers[STREAM_HEADER] === "1";
    let beat: NodeJS.Timeout | undefined;
    if (streamed) {
      res.status(200).set({ "Content-Type": "application/json", [STREAM_HEADER]: "1" });
      res.flushHeaders();
      beat = setInterval(() => res.write(" "), HEARTBEAT_MS);
      res.on("close", () => clearInterval(beat));
    }
    const reply = (status: number, body: Record<string, unknown>) => {
      clearInterval(beat);
      if (streamed) res.end(JSON.stringify({ status, ...body }));
      else res.status(status).json(body);
    };
    try {
      const result = (await (
        await toolClient
      ).callTool(
        { name, arguments: args ?? {} },
        undefined,
        // The SDK's 60 s default cuts off a grant that starts containers, or a close-out.
        { timeout: 15 * 60_000 },
      )) as CallToolResult;
      const code = (result.structuredContent as { code?: string } | undefined)?.code;
      if (result.isError) {
        reply(400, { error: textOf(result), code: code ?? "TOOL" });
        return;
      }
      reply(200, { structuredContent: result.structuredContent ?? null, text: textOf(result) });
    } catch (e) {
      reply(500, { error: (e as Error).message, code: "INTERNAL" });
    }
  });

  // The SSE responses still open: shutdown ends them, as their clients never do.
  const openStreams = new Set<Response>();
  const untilClosed = (res: Response) => {
    openStreams.add(res);
    res.on("close", () => openStreams.delete(res));
  };

  // Follow logs (SW-184): SSE, as the dashboard's /api/session/stream. Each
  // chunk is a JSON string so embedded newlines can't split an event.
  app.get("/api/logs/stream", (req: Request, res: Response) => {
    const q = (k: string) =>
      typeof req.query[k] === "string" ? (req.query[k] as string) : undefined;
    let feature: string;
    try {
      ({ feature } = resolveFeature(q("feature"), req.headers));
    } catch (e) {
      const code = e instanceof SandboxError ? e.code : "WORKSPACE";
      res.status(code === "SCOPE" ? 403 : 400).json({ error: (e as Error).message, code });
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.flushHeaders?.();
    untilClosed(res);
    const tail = composeLogsStream(feature, q("service") ?? null, (chunk) => {
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    });
    req.on("close", () => tail.stop());
    tail.done.then(
      () => res.end("event: end\ndata: \n\n"),
      (e: Error) => res.end(`event: error\ndata: ${JSON.stringify(e.message)}\n\n`),
    );
  });

  // ACP activity (spike): `werkmeister internal acp` relays post each session's latest line,
  // and the UIs follow them as SSE instead of polling. A workspace token posts and sees only
  // its own workspace. Left out of the restart guard's tracking, like the log follow.
  const acp = createAcpHub();
  const acpVisible = (scope: Scope, workspace: string | null) =>
    scope.scope === "machine" || workspace === scope.name;
  // The app has parsed the body already, at Express's default limit of 100 kB.
  app.post("/api/acp/events", (req: Request, res: Response) => {
    const scope = scopeOfReq(res);
    for (const a of activitiesOf(req.body)) if (acpVisible(scope, a.workspace)) acp.publish(a);
    for (const e of entriesOf(req.body)) if (acpVisible(scope, e.workspace)) acp.publishEntry(e);
    res.status(204).end();
  });
  app.get("/api/acp/stream", (req: Request, res: Response) => {
    const scope = scopeOfReq(res);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.flushHeaders?.();
    untilClosed(res);
    const write = (a: AcpActivity) => {
      if (acpVisible(scope, a.workspace)) res.write(`data: ${JSON.stringify(a)}\n\n`);
    };
    for (const a of acp.snapshot()) write(a);
    const leave = acp.subscribe(write);
    // A comment line: keeps undici's body timeout and any proxy from closing a quiet stream.
    const beat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
    req.on("close", () => {
      clearInterval(beat);
      leave();
    });
  });

  // What each session said (SW-1644): a `session` event per history kept, then an `entry` per
  // change, which the client folds in with AcpHistory. Apart from /api/acp/stream, whose clients
  // show whatever comes last.
  app.get("/api/acp/conversation", (req: Request, res: Response) => {
    const scope = scopeOfReq(res);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.flushHeaders?.();
    untilClosed(res);
    const write = (name: string, data: { workspace: string }) => {
      if (acpVisible(scope, data.workspace))
        res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    for (const c of acp.conversations()) write("session", c);
    const leave = acp.subscribeEntries((e) => {
      // A stuck client would buffer text past the hub's own limit; it reconnects to a fresh history.
      if (res.writableLength > ACP_BACKLOG_MAX) res.destroy();
      else write("entry", e);
    });
    const beat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
    req.on("close", () => {
      clearInterval(beat);
      leave();
    });
  });

  // The state the UIs show, pushed: a snapshot, then one action per change (event_hub.ts).
  app.get("/api/events/stream", (req: Request, res: Response) => {
    untilClosed(res);
    const scope = scopeOfReq(res);
    const visible = (channel: string) =>
      scope.scope === "machine" || channel === `workspace:/${scope.name}`;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.flushHeaders?.();
    const write = (name: string, data: unknown) =>
      res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    const leave = live.subscribe({
      snapshot: (events) =>
        write(
          "snapshot",
          events.filter((e) => visible(e.channel)),
        ),
      action: (e) => {
        if (visible(e.channel)) write("action", e);
      },
    });
    const beat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
    req.on("close", () => {
      clearInterval(beat);
      leave();
    });
  });

  app.all("/mcp", async (req: Request, res: Response) => {
    const server = createServer({ scoped: scopeOfReq(res).scope === "workspace" });
    // SW-722: our own keep-alive, not the SDK default, keeps a quiet call under undici's 300 s bodyTimeout.
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      keepAliveMs: HEARTBEAT_MS,
    });
    // Closing the server on disconnect is also the abort: Protocol._onclose()
    // aborts every in-flight request handler's controller, which is the
    // `extra.signal` the six long-running tools pass into core. A client that
    // hangs up stops the work — the remote equivalent of Ctrl-C.
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      daemonLog.error({ err: error }, "MCP request failed");
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  // Express's own handler logs a body that is not JSON by quoting it, and quotes it back (SW-1644).
  // `type` is set only on body-parser's errors.
  app.use(
    (
      err: Error & { type?: string; status?: number },
      _req: Request,
      res: Response,
      next: NextFunction,
    ) => {
      if (err.type && err.status) res.status(err.status).end();
      else next(err);
    },
  );

  // Node's listening callback takes no arguments -- a bind failure
  // (EADDRINUSE, etc.) arrives as an "error" event on the server instead, so
  // that's where the failure has to be handled. Diagnostics go to stderr, as the
  // daemon's launchd log collects it.
  const httpServer = app.listen(port, host, () => {
    const rssMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
    console.error(
      `[werkmeister-mcp] listening on http://${host}:${port}/mcp (pid ${process.pid}, rss ${rssMb} MB)`,
    );
  });
  httpServer.on("error", (err: Error) => {
    daemonLog.error({ err }, "failed to start server");
    console.error("Failed to start server:", err);
    process.exit(1);
  });

  // Checks its own tokens and Origin: an upgrade request never reaches Express.
  const ahp = attachAhpHost({
    server: httpServer,
    hub: acp,
    tickMs: Math.min(HEARTBEAT_MS, 30_000),
    backlogMax: ACP_BACKLOG_MAX,
  });

  const shutdown = () => {
    httpServer.close(() => process.exit(0));
    ahp.close();
    // An open VS Code view holds two for good, and `daemon restart` gives up after 15 s.
    for (const res of openStreams) res.destroy();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function main(): Promise<void> {
  // Without this an old `main.js --stdio` launch would try to bind the daemon's port.
  if (process.argv.includes("--stdio")) {
    console.error(
      "[werkmeister-mcp] --stdio moved to the session proxy (SW-344): run `werkmeister internal mcp` " +
        "(dist/proxy.js).",
    );
    process.exit(1);
  }
  await startHttp();
}

// realpath on both sides: a launcher may reach this file through a symlink.
const isEntry =
  process.argv[1] !== undefined &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isEntry) {
  main().catch((e) => {
    daemonLog.error({ err: e }, "daemon crashed");
    console.error(e);
    process.exit(1);
  });
}
