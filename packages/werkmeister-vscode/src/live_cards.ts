/**
 * SW-1612: the cards' state as the daemon pushes it, one workspace at a time. Free of any `vscode`
 * import, like build-tree.ts, so it runs under `node --test`.
 */

import type { InfraStatus, PushedWorkspace, WorkspaceStatus } from "werkmeister-core";
import type { DaemonEvent } from "werkmeister-core/daemon_client";
import { SandboxError } from "werkmeister-core/errors";

export interface LiveCards {
  workspaces: ReadonlyMap<string, PushedWorkspace>;
  infra?: InfraStatus;
  /** The daemon's own `status` failed, e.g. Docker is down: shown as a failed poll is. */
  error?: SandboxError;
}

/** The same state from a poll, while the stream is down. */
export async function fromPoll(
  rows: { statuses: WorkspaceStatus[]; infra: InfraStatus },
  read: (name: string) => Promise<Omit<PushedWorkspace, "status">>,
): Promise<LiveCards> {
  const workspaces = await Promise.all(
    rows.statuses.map(
      async (status) => [status.name, { status, ...(await read(status.name)) }] as const,
    ),
  );
  return { workspaces: new Map(workspaces), infra: rows.infra };
}

/** What `buildTree` and `stripOf` take of it. */
export function treeInputs(cards: LiveCards) {
  const each = <T>(f: (w: PushedWorkspace) => T) =>
    new Map([...cards.workspaces].map(([name, w]) => [name, f(w)]));
  return {
    statuses: [...cards.workspaces.values()].map((w) => w.status),
    extra: {
      outputs: each((w) => w.outputs),
      lifecycles: each((w) => w.lifecycle.state),
      infra: cards.infra,
    },
    prFiles: each((w) => w.lifecycle.prs),
  };
}

/** The snapshot every (re)connect starts with replaces all there was. */
export const fromSnapshot = (events: DaemonEvent[]): LiveCards =>
  events.reduce(applyEvent, { workspaces: new Map() });

/** *cards* after one event: the same object when it is another feature's, else only what it names differs. */
export function applyEvent(cards: LiveCards, e: DaemonEvent): LiveCards {
  if (e.type === "workspace/status") {
    const name = e.channel.slice("workspace:/".length);
    const workspaces = new Map(cards.workspaces);
    if (e.value) workspaces.set(name, e.value as PushedWorkspace);
    else workspaces.delete(name);
    return { ...cards, workspaces };
  }
  if (e.type === "infra/status") return { ...cards, infra: (e.value as InfraStatus) ?? undefined };
  if (e.type === "status/error") {
    const v = e.value as { message: string; code: string } | null;
    return { ...cards, error: v ? new SandboxError(v.message, v.code) : undefined };
  }
  return cards;
}
