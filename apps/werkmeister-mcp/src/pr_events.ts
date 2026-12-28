/**
 * SW-1031: a GitHub event moves the PR part of a card. The event names only a repo, so each one
 * rereads the PRs of the workspaces with a worktree of it and sends what `workspace-prs` would say.
 */

import { getWorkspacePRs, type WorkspacePrs } from "werkmeister-core";
import type { EventHub } from "./event_hub.js";

/** One CI run sends dozens of events, and each read costs a `gh` call per worktree. */
const GAP_MS = 10_000;

interface RepoReads {
  startedAt: number;
  timer?: NodeJS.Timeout;
  running: boolean;
  again: boolean;
  /** A second look, after an UNKNOWN or a failed `gh`, is due or done; a new event clears it. */
  retried: boolean;
}

export function createPrEvents(
  hub: EventHub,
  deps: { log: (msg: string) => void; read?: typeof getWorkspacePRs },
) {
  const read = deps.read ?? getWorkspacePRs;
  const repos = new Map<string, RepoReads>();
  let connected = false;
  let on = false;
  const tell = () => hub.set({ channel: "daemon:/", type: "github/receiving", value: on });

  hub.source(async () => {
    connected = true;
    tell();
    return () => {
      connected = false;
      for (const r of repos.values()) clearTimeout(r.timer);
      repos.clear();
    };
  });

  const run = async (repo: string, r: RepoReads) => {
    r.timer = undefined;
    r.running = true;
    r.startedAt = Date.now();
    let all: WorkspacePrs[] = [];
    try {
      all = await read({ repo });
    } catch (e) {
      deps.log(`pr events: could not read the PRs of ${repo}: ${(e as Error).message}`);
    }
    r.running = false;
    if (!connected) return;
    // Sent, not kept: by the next snapshot it could be an old PR state.
    for (const { name, ...value } of all)
      hub.emit({ channel: `workspace:/${name}`, type: "workspace/prs", value });
    const unread = all.filter((w) => w.repos.some((p) => p.unread)).map((w) => w.name);
    if (unread.length) deps.log(`pr events: gh could not read the PRs of ${unread.join(", ")}`);
    // GitHub works out `mergeable` after the event that changed it: look once more, as after a failed read.
    const unknown = all.some((w) => w.repos.some((p) => p.mergeable === "UNKNOWN"));
    // An event during this read gets a read of its own, and a second look after that.
    r.retried = (unknown || unread.length > 0) && !r.retried && !r.again;
    if (r.again || r.retried) soon(repo, r);
  };

  function soon(repo: string, r: RepoReads): void {
    r.again = r.running;
    if (r.running) return;
    r.timer ??= setTimeout(
      () => void run(repo, r),
      Math.max(0, r.startedAt + GAP_MS - Date.now()),
    ).unref();
  }

  return {
    /** The first event reads at once; more for the same repo share one read 10 s after the last. */
    changed(repo: string): void {
      if (!connected) return;
      const r = repos.get(repo) ?? { startedAt: 0, running: false, again: false, retried: false };
      repos.set(repo, r);
      r.retried = false;
      soon(repo, r);
    },
    /** Whether GitHub events arrive at all; a client that hears false checks by itself. */
    onReceiving(next: boolean): void {
      on = next;
      tell();
    },
  };
}
