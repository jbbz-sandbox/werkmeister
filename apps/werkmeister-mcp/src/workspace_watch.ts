/**
 * SW-1612: a workspace's state on the event stream within 2 s of a change. Docker events and file
 * watches only say when to look; what to send comes from one `status` sweep over every workspace,
 * so an event can never disagree with what `status` reports.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  type InfraStatus,
  lifecycleOf,
  type PushedWorkspace,
  stageOutputs,
  type WorkspaceStatus,
} from "werkmeister-core";
import { sessionsDir } from "werkmeister-core/agent_state";
import { workspacesRoot } from "werkmeister-core/config";
import { watchContainers } from "werkmeister-core/docker";
import { dotDir } from "werkmeister-core/dot_dir";
import type { EventHub } from "./event_hub.js";
import { connectInMemoryClient, createServer } from "./server.js";

/** A change waits this long for the ones that come with it. */
const DEBOUNCE_MS = 250;
/** Sweeps start at least this far apart. With a sweep under 500 ms, a change still arrives within 2 s. */
const MIN_GAP_MS = 1000;
/**
 * What no watch sees: a file outside the watched folders, a missed event.
 * shortcut: a JIT run's notes and a file at the workspace's top level wait for this; watch them too
 * once their cards need to move faster.
 */
const SAFETY_MS = 30_000;
const DOCKER_RETRY_MS = 5000;

/** Every folder whose files change a card, never recursive: worktrees and node_modules sit beside them. */
function watchedFolders(root: string): string[] {
  const dirs = (p: string) => {
    try {
      return fs
        .readdirSync(p, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => path.join(p, e.name));
    } catch {
      return [];
    }
  };
  return [
    root,
    ...dirs(root).flatMap((ws) => [
      dotDir(ws),
      sessionsDir(ws),
      ...dirs(path.join(ws, "stages")).map((stage) => path.join(stage, "output")),
    ]),
  ];
}

/** Watches {@link watchedFolders}; `sync` catches up with folders that came or went. */
function folderWatch(root: string, onChange: () => void): { sync(): void; close(): void } {
  const watchers = new Map<string, fs.FSWatcher>();
  const drop = (dir: string) => {
    watchers.get(dir)?.close();
    watchers.delete(dir);
  };
  return {
    sync() {
      const want = new Set(watchedFolders(root));
      for (const dir of [...watchers.keys()]) if (!want.has(dir)) drop(dir);
      for (const dir of want) {
        if (watchers.has(dir)) continue;
        try {
          // On an error the folder went away or the host is out of watches: the next sync tries again.
          watchers.set(
            dir,
            fs.watch(dir, () => onChange()).on("error", () => drop(dir)),
          );
        } catch {
          // Not there yet, e.g. no session has run.
        }
      }
    },
    close() {
      for (const dir of [...watchers.keys()]) drop(dir);
    },
  };
}

/** Runs *work* soon after a change: never twice at once, never closer than MIN_GAP_MS, none lost. */
function coalesce(work: () => Promise<void>) {
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let again = false;
  let stopped = false;
  let started = 0;
  const run = async () => {
    timer = undefined;
    running = true;
    started = Date.now();
    await work();
    running = false;
    if (again) {
      again = false;
      soon();
    }
  };
  const soon = () => {
    if (stopped) return;
    if (running) again = true;
    else
      timer ??= setTimeout(
        () => void run(),
        Math.max(DEBOUNCE_MS, started + MIN_GAP_MS - Date.now()),
      );
  };
  return {
    run,
    soon,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/** One `status` read put on *hub*, with what a card needs beside it. */
function sweeper(hub: EventHub, client: Client, root: string, signal: AbortSignal) {
  let names = new Set<string>();
  const daemon = (type: string, value: unknown) => hub.set({ channel: "daemon:/", type, value });
  const workspace = (name: string, value: PushedWorkspace | null) =>
    hub.set({ channel: `workspace:/${name}`, type: "workspace/status", value });
  const pushed = async (s: WorkspaceStatus): Promise<PushedWorkspace> => {
    const dir = path.join(root, s.name);
    return {
      // An age: it differs on every read, so it would push every card every time.
      status: { ...s, workspaceState: { ...s.workspaceState, oldestNeedMs: null } },
      lifecycle: lifecycleOf(dir),
      outputs: await stageOutputs(dir),
    };
  };
  return async () => {
    try {
      const res = (await client.callTool({ name: "status", arguments: {} })) as CallToolResult;
      const data = res.structuredContent as
        | { statuses?: WorkspaceStatus[]; infra?: InfraStatus; code?: string }
        | undefined;
      const values = await Promise.all((data?.statuses ?? []).map(pushed));
      if (signal.aborted) return;
      const text = res.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
      daemon("status/error", res.isError ? { message: text, code: data?.code ?? "TOOL" } : null);
      if (!data?.statuses) return;
      daemon("infra/status", data.infra);
      for (const v of values) workspace(v.status.name, v);
      const now = new Set(values.map((v) => v.status.name));
      for (const gone of names) if (!now.has(gone)) workspace(gone, null);
      names = now;
    } catch (e) {
      if (!signal.aborted)
        daemon("status/error", { message: (e as Error).message, code: "INTERNAL" });
    }
  };
}

/** Watches until the returned stop is called; resolves once the first sweep is on *hub*. */
export async function watchWorkspaces(hub: EventHub): Promise<() => void> {
  const abort = new AbortController();
  const server = createServer();
  const client = await connectInMemoryClient(server, "werkmeister-events");
  const root = workspacesRoot();
  const sweep = sweeper(hub, client, root, abort.signal);
  const sweeps = coalesce(async () => {
    // Watched before they are read, so a change in between still brings another sweep.
    folders.sync();
    await sweep();
  });
  const folders = folderWatch(root, sweeps.soon);

  void (async () => {
    while (!abort.signal.aborted) {
      await watchContainers(sweeps.soon, abort.signal);
      // The Engine went away or is not up yet: say so now, and look again when it is back.
      sweeps.soon();
      await new Promise((r) => setTimeout(r, DOCKER_RETRY_MS).unref());
    }
  })();
  const safety = setInterval(sweeps.soon, SAFETY_MS);
  await sweeps.run();
  return () => {
    abort.abort();
    clearInterval(safety);
    sweeps.stop();
    folders.close();
    void server.close();
  };
}
