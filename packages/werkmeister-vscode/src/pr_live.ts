/**
 * SW-1031: the cards' PRs as the daemon pushes them, over the last full read. Free of any `vscode`
 * import, like build-tree.ts, so it runs under `node --test`.
 */

import type { WorkspacePrs } from "werkmeister-core";
import type { DaemonEvent } from "werkmeister-core/daemon_client";
import { prNeeds } from "werkmeister-core/workspace_state";

/**
 * *w*, a PR `gh` could not read taken from *known*: what the card has is likelier true than "no PR".
 * It stays `unread`, so `retry` still asks for it.
 */
function withKnown(w: WorkspacePrs, known?: WorkspacePrs): WorkspacePrs {
  if (!w.repos.some((r) => r.unread)) return w;
  const repos = w.repos.map((r) => {
    if (!r.unread) return r;
    const k = known?.repos.find((k) => k.repo === r.repo && k.branch === r.branch);
    return { ...(k ?? r), unread: true };
  });
  return { ...w, repos, ...prNeeds(repos) };
}

/** Every workspace's PRs: undefined until the first read lands, null when the last one failed. */
export class LivePrs {
  all: Map<string, WorkspacePrs> | null | undefined;
  /** Whether the daemon hears from GitHub; until it says so, assume not. */
  receiving = false;
  private reads = 0;
  /** What events said while a read is under way, oldest first. */
  private pushed: WorkspacePrs[] = [];
  private retrying?: ReturnType<typeof setTimeout>;

  get reading(): boolean {
    return this.reads > 0;
  }

  private get unread(): boolean {
    return (
      this.all === null || [...(this.all ?? [])].some(([, w]) => w.repos.some((r) => r.unread))
    );
  }

  /** Runs *read* in *ms* if a PR is still unread then: while events arrive nothing else polls. */
  // shortcut: one PR `gh` can never read keeps this going; back off if its rate limit shows up.
  retry(read: () => void, ms: number): void {
    if (!this.unread) return;
    this.retrying ??= setTimeout(() => {
      this.retrying = undefined;
      if (this.unread && this.receiving) read();
    }, ms);
  }

  /** A full read. The events that arrived after it started know better than it does. */
  async read(get: () => Promise<WorkspacePrs[]>): Promise<void> {
    const started = this.pushed.length;
    this.reads += 1;
    try {
      const newer = (w: WorkspacePrs) =>
        this.pushed
          .slice(started)
          .filter((p) => p.name === w.name)
          .reduce((seen, p) => withKnown(p, seen), withKnown(w, this.all?.get(w.name)));
      this.all = new Map((await get()).map((w) => [w.name, newer(w)]));
    } catch {
      this.all = null;
    } finally {
      this.reads -= 1;
      if (!this.reads) this.pushed = [];
    }
  }

  /** True when a card changed. */
  apply(e: DaemonEvent): boolean {
    if (e.type === "github/receiving") this.receiving = e.value === true;
    if (e.type !== "workspace/prs") return false;
    const name = e.channel.slice("workspace:/".length);
    const prs = { name, ...(e.value as Omit<WorkspacePrs, "name">) };
    if (this.reads) this.pushed.push(prs);
    if (!this.all) return false;
    this.all = new Map(this.all).set(name, withKnown(prs, this.all.get(name)));
    return true;
  }

  /** The snapshot carries no PRs, only whether events arrive. */
  connect(events: DaemonEvent[]): void {
    this.receiving = events.some((e) => e.type === "github/receiving" && e.value === true);
  }
}
