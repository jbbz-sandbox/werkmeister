/**
 * VS Code plumbing for the Workspaces view: fetch the three payloads, hand them
 * to the pure builder, and post the cards to the webview. No display logic lives
 * here — build-tree.ts decides the words, cards.ts the markup. The host daemon
 * pushes each workspace's state (SW-1612) and does the Docker and telepresence
 * reads (SW-184); the workspace list is a file read, kept local.
 *
 * A webview rather than a TreeView because a tree row is one line that cannot wrap.
 */

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import * as vscode from "vscode";
import {
  getWorkspacePRs,
  type InfraStatus,
  type InterceptsResult,
  interceptsFromSnapshot,
  lifecycleOf,
  listWorkspaces,
  type NeedItem,
  stageOutputs,
  type WorkspaceEntry,
  type WorkspaceStatus,
} from "werkmeister-core";
import type { AcpActivity } from "werkmeister-core/acp_relay";
import { workspacesRoot } from "werkmeister-core/config";
import { callTool, streamAcpActivity, streamEvents } from "werkmeister-core/daemon_client";
import { projectFor } from "werkmeister-core/issue_tracker";
import type { WorkspaceResources } from "werkmeister-core/resources";
import type { InterceptsSnapshot } from "werkmeister-core/status";
import type { PrInput, StatusStrip } from "werkmeister-ui";
import {
  badgeOf,
  boardUrl,
  buildTree,
  inTerminal,
  LEGEND_NODE,
  prFilesKey,
  refreshErrorNode,
  stripOf,
  type WsNode,
} from "./build-tree.js";
import { CARD_COMMANDS, findNode, REVIEW_CLICKS, renderCards } from "./cards.js";
import { applyEvent, fromPoll, fromSnapshot, type LiveCards, treeInputs } from "./live_cards.js";
import { followWhileVisible, pollWhileVisible } from "./poll.js";
import { LivePrs } from "./pr_live.js";
import type { ReviewView } from "./review_view.js";
import { VIEW_CSS } from "./view-css.js";
import { type EventFollower, followEvents } from "./watch_events.js";

/** SW-1612: the daemon pushes the cards; this poll runs only while its event stream is down. */
const FALLBACK_POLL_MS = 15_000;
/** The stats sweep costs the daemon about a second per run, so CPU/memory refresh on a slower clock (SW-41). */
const RESOURCE_POLL_MS = 30000;
/** How long to wait before following a daemon stream again after it dropped (daemon restart or down). */
const ACP_RETRY_MS = 5000;
/** How soon a card's review shows a new commit (SW-1749). Git runs only for a branch that moved. */
const REVIEW_POLL_MS = 5000;

/** The page is a shell: the host posts the cards, a click posts back a command id and a node id. */
function shell(): string {
  const nonce = randomBytes(16).toString("base64");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">${VIEW_CSS}</style>
</head>
<body>
<main id="root"></main>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const root = document.getElementById("root");
let shown;
addEventListener("message", (e) => {
  // A redraw replaces every element: keep the keyboard where it was (SW-865). An aria-hidden arrow can't take it.
  const { cmd, id, arg } = document.activeElement?.dataset ?? {};
  root.innerHTML = e.data.html;
  if (cmd) [...root.querySelectorAll("[data-cmd]:not([aria-hidden])")].find(({ dataset: d }) => d.cmd === cmd && d.id === id && d.arg === arg)?.focus({ preventScroll: true });
  // Follow the review only when it moved to another file, so a redraw or a folded commit never scrolls the page (SW-1749).
  const review = root.querySelector("[data-shown]");
  if (review && review.dataset.shown !== shown) (review.querySelector("[aria-current]") ?? review.querySelector("button")).scrollIntoView({ block: "nearest" });
  shown = review?.dataset.shown;
});
root.addEventListener("click", (e) => {
  const el = e.target.closest("[data-cmd]");
  if (!el) return;
  e.preventDefault();
  vscode.postMessage({ cmd: el.dataset.cmd, id: el.dataset.id, arg: el.dataset.arg });
});
vscode.postMessage({ cmd: "ready" });
</script>
</body>
</html>`;
}

/** The memento key and the `when` context key the two title-bar commands swap on. */
const HIDE_MERGED = "sandbox.mergedHidden";
/** The `when` context key that shows the Jira board icon only when there is a board. */
const HAS_BOARD = "sandbox.hasBoard";
/** The `when` context key that shows ↻ Refresh PRs only while PR events are off (SW-1031). */
const PR_FALLBACK = "sandbox.prFallback";
const PR_FALLBACK_MS = 120_000;

export class WorkspacesView implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private roots: WsNode[] = [];
  private strip: StatusStrip = { chips: [], host: null };
  /** ACP relay (spike): the latest pushed activity per workspace name. */
  private live = new Map<string, AcpActivity>();
  /** Who hears the daemon's event stream (watch_events.ts). */
  private readonly followers: EventFollower[] = [];
  /** The lines under the strip, by who set them. */
  private readonly notices = new Map<string, string>();
  private loading = false;
  /** What the daemon pushed last, or the last poll found while its stream was down. */
  private cards: LiveCards | undefined;
  private streaming = false;
  private listed: { workspaces: WorkspaceEntry[]; intercepts: InterceptsResult } | undefined;
  /** Undefined until the first fetch lands; null when it failed (the card's "PRs unavailable"). */
  private prs: Map<string, PrInput[]> | null | undefined;
  private prNeeds = new Map<string, { prNeeds: NeedItem[]; phaseDetail: string | null }>();
  private prsRequested = false;
  /** The last poll's {@link prFilesKey}: a change refetches PRs (SW-818). */
  private prFiles: string | undefined;
  private legend = false;
  /** The one-line cards a click opened (SW-865); kept here, since every redraw replaces the page. */
  private readonly opened = new Set<string>();
  /** Undefined until the first sweep lands; null when it failed. */
  private resources: WorkspaceResources | null | undefined;
  private sweeping = false;
  /** SW-1003; kept in the extension, since the webview redraws on every change and would reset a control in it. */
  private hideMerged: boolean;
  constructor(
    private readonly memento: vscode.Memento,
    private readonly review: ReviewView,
  ) {
    this.hideMerged = memento.get(HIDE_MERGED, false);
    review.onDidChange(() => this.post());
    this.followers.push(this.liveCards);
    void vscode.commands.executeCommand("setContext", HIDE_MERGED, this.hideMerged);
    this.followers.push(this.prEvents);
  }

  setHideMerged(on: boolean): void {
    this.hideMerged = on;
    void this.memento.update(HIDE_MERGED, on);
    void vscode.commands.executeCommand("setContext", HIDE_MERGED, on);
    this.post();
  }

  toggleLegend(): void {
    this.legend = !this.legend;
    this.post();
  }

  refresh(): void {
    // A task ending or a setting changing before the view opens has nothing to redraw (SW-979).
    if (this.view) void this.load();
  }

  /**
   * One `gh pr list` per repo worktree, so this runs on first load, on a (re)connect, when a PR
   * file changes (SW-818) and every 2 minutes while no PR events arrive or a PR is still unread; events do the rest (SW-1031).
   */
  async refreshPrs(): Promise<void> {
    this.prsRequested = true;
    await this.livePrs.read(getWorkspacePRs);
    this.takePrs();
  }

  private takePrs(): void {
    const all = this.livePrs.all;
    this.prs = all && new Map([...all].map(([name, w]) => [name, w.repos]));
    // No stale PR needs beside "PRs unavailable".
    this.prNeeds = new Map(
      [...(all ?? [])].map(([name, w]) => [name, { prNeeds: w.needs, phaseDetail: w.phaseDetail }]),
    );
    // Hidden: skipped, as showing the view again reads them anyway.
    this.livePrs.retry(() => this.view?.visible && this.readPrs(), PR_FALLBACK_MS);
    this.refresh();
  }

  /** SW-1031: PRs follow GitHub's events, and are read again and again only while none arrive. */
  private readonly livePrs = new LivePrs();
  private readonly prEvents: EventFollower = {
    snapshot: (events) => {
      this.livePrs.connect(events);
      this.readPrs();
    },
    action: (e) => {
      if (this.livePrs.apply(e)) this.takePrs();
      else if (e.type === "github/receiving") this.showPrFallback(!this.livePrs.receiving);
    },
    state: (up) => this.showPrFallback(!up || !this.livePrs.receiving),
    fallback: {
      poll: () => this.readPrs(),
      everyMs: PR_FALLBACK_MS,
      alsoWhile: () => !this.livePrs.receiving,
    },
  };

  /** Not on top of a read already under way: it costs the same `gh` calls again. */
  private readPrs(): void {
    if (!this.livePrs.reading) void this.refreshPrs();
  }

  /** Says that PRs are polled, and brings ↻ Refresh PRs back for as long. */
  private showPrFallback(on: boolean): void {
    if (on) this.notices.set("prs", "PR events are off: checking every 2 min");
    else this.notices.delete("prs");
    void vscode.commands.executeCommand("setContext", PR_FALLBACK, on);
    this.post();
  }

  /**
   * Poll only while the view is visible. A hidden view costs nothing, and a
   * fetch-once-on-open design freezes the indicator dots.
   * The scheduling itself lives in poll.ts so it can be unit-tested.
   */
  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = shell();
    // A WebviewView's visibility event carries no payload; poll.ts wants the flag.
    const visibility = {
      get visible() {
        return view.visible;
      },
      onDidChangeVisibility: (listener: (e: { visible: boolean }) => void) =>
        view.onDidChangeVisibility(() => listener({ visible: view.visible })),
    };
    const stops = [
      pollWhileVisible(visibility, () => void this.sweep(), RESOURCE_POLL_MS),
      followWhileVisible(visibility, () => this.followAcp()),
      followWhileVisible(visibility, () => {
        this.checkReviews(true);
        const timer = setInterval(() => this.checkReviews(), REVIEW_POLL_MS);
        return () => clearInterval(timer);
      }),
    ];
    const unfollow = followEvents(visibility, streamEvents, this.followers, ACP_RETRY_MS);
    const messages = view.webview.onDidReceiveMessage((m) => this.onMessage(m));
    // The cue moves on a tab switch at once, from the cached cards: no fetch (SW-864).
    const terminal = vscode.window.onDidChangeActiveTerminal(() => this.post());
    view.onDidDispose(() => {
      for (const stop of stops) stop();
      unfollow();
      messages.dispose();
      terminal.dispose();
      this.view = undefined;
      // A view opened again starts with a poll, not with cards from before.
      this.streaming = false;
    });
  }

  /** SW-1612: the cards follow the daemon's stream, and are polled while it is down. */
  private readonly liveCards: EventFollower = {
    snapshot: (events) => {
      this.cards = fromSnapshot(events);
      this.streaming = true;
      this.refresh();
    },
    action: (e) => {
      if (!this.cards) return;
      const before = this.cards;
      this.cards = applyEvent(before, e);
      if (this.cards === before) return;
      // A workspace that came or went: the list itself has to be read again.
      const known = (cards: LiveCards) => [...cards.workspaces.keys()].join();
      if (known(before) === known(this.cards)) this.draw();
      else this.refresh();
    },
    state: (up) => {
      this.streaming = up;
      if (up) this.notices.delete("live");
      else this.notices.set("live", "Live updates are off: checking every 15 s");
      this.post();
    },
    fallback: { poll: () => this.refresh(), everyMs: FALLBACK_POLL_MS },
  };

  /**
   * ACP relay (spike): follow the daemon's pushed activity while the view shows, so a card's
   * live line moves the moment the agent does, not on the next poll. A dropped stream (daemon
   * restart, or down) is followed again after a pause. Returns the stop.
   */
  private followAcp(): () => void {
    let stopped = false;
    let tail: { stop: () => void } | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const follow = () => {
      const t = streamAcpActivity((a) => this.onAcp(a));
      tail = t;
      const again = () => {
        if (!stopped) retry = setTimeout(follow, ACP_RETRY_MS);
      };
      t.done.then(again, again);
    };
    follow();
    return () => {
      stopped = true;
      clearTimeout(retry);
      tail?.stop();
    };
  }

  private onAcp(a: AcpActivity): void {
    if (!a.workspace) return;
    this.live.set(a.workspace, a);
    this.post();
    // These change the card's state row too, which comes from the status poll: fetch it now.
    if (a.kind === "needs-you" || a.kind === "turn-end") this.refresh();
  }

  /** Which cards have commits to review. From the list, not the cards: those are gone while the daemon is down. */
  private checkReviews(all = false): void {
    if (this.listed && this.view?.visible)
      void this.review.check(
        this.listed.workspaces.map((w) => w.path),
        all,
      );
  }

  /** The page reloads whenever the view is shown again, and says so; the rest are clicks. */
  private onMessage(m: { cmd?: unknown; id?: unknown; arg?: unknown }): void {
    if (m.cmd === "ready") {
      this.post();
      return;
    }
    // The node comes from our own tree by id; of the rest, only a review row's key and an index (SW-1508) are passed on.
    const node = typeof m.id === "string" && m.id ? findNode(this.roots, m.id) : undefined;
    if (m.cmd === "toggle" && typeof m.id === "string") {
      // A card can be whole for its review alone: folding it closes that, and must not then open it.
      const closed = node?.workspace && this.review.close(node.workspace.path);
      if (!this.opened.delete(m.id) && !closed) this.opened.add(m.id);
      this.post();
      return;
    }
    const click = REVIEW_CLICKS.find((c) => c === m.cmd);
    if (click) {
      const key = typeof m.arg === "string" ? m.arg : undefined;
      if (node?.workspace) void this.review.click(click, node.workspace, key);
      return;
    }
    if (typeof m.cmd !== "string" || !CARD_COMMANDS.includes(m.cmd)) return;
    const index = typeof m.arg === "string" && /^\d+$/.test(m.arg) ? Number(m.arg) : undefined;
    void vscode.commands.executeCommand(m.cmd, node, index);
  }

  private post(): void {
    const nodes = this.legend ? [LEGEND_NODE, ...this.roots] : this.roots;
    const workspaces = this.roots.flatMap((n) => (n.workspace ? [n.workspace] : []));
    const html = renderCards(nodes, {
      inTerminal: inTerminal(
        workspaces,
        terminalCwd(vscode.window.activeTerminal),
        workspacesRoot(),
      ),
      strip: this.strip,
      notices: this.notices.values(),
      hideMerged: this.hideMerged,
      live: this.live,
      opened: this.opened,
      reviews: this.review.cards(),
    });
    void this.view?.webview.postMessage({ html });
    // The board icon's `when` clause; a config edit shows or hides it on the next post.
    void vscode.commands.executeCommand("setContext", HAS_BOARD, currentBoardUrl() !== null);
    if (this.view) this.view.badge = badgeOf(this.strip);
  }

  /** Undefined until the first sweep lands, null when it failed: the strip's host line. */
  private host() {
    return this.resources === undefined ? undefined : (this.resources?.host ?? null);
  }

  /** Kept apart from load(): a slow sweep must never hold up the rows. */
  private async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      this.resources = (await callTool<WorkspaceResources>("resources")).data;
    } catch {
      this.resources = null;
    } finally {
      this.sweeping = false;
    }
    this.refresh();
  }

  private async load(): Promise<void> {
    // ponytail: skip an overlapping poll rather than queueing. A slow docker ps
    // just means one fewer refresh, never a backlog.
    if (this.loading) return;
    this.loading = true;
    if (!this.prsRequested) void this.refreshPrs();
    try {
      // Independent reads — a failed intercept lookup must not cost the list.
      const [{ workspaces }, polled, intercepts] = await Promise.all([
        listWorkspaces(),
        this.streaming ? null : pollCards(),
        callTool<InterceptsSnapshot>("intercepts").then((r) => interceptsFromSnapshot(r.data)),
      ]);
      this.listed = { workspaces, intercepts };
      // A snapshot that landed meanwhile is newer than the poll.
      if (polled && !this.streaming) this.cards = polled;
      this.draw();
      this.checkReviews();
    } catch (e) {
      this.failed(e);
    } finally {
      this.loading = false;
    }
  }

  /** Every card from what is in memory: no fetch, so an event can afford it. */
  private draw(): void {
    if (!this.listed || !this.cards) return;
    if (this.cards.error) {
      this.failed(this.cards.error);
      return;
    }
    const { statuses, extra: pushed, prFiles: files } = treeInputs(this.cards);
    const prFiles = prFilesKey(files);
    if (this.prFiles !== undefined && prFiles !== this.prFiles) void this.refreshPrs();
    this.prFiles = prFiles;
    const extra = {
      ...pushed,
      prs: this.prs,
      prNeeds: this.prNeeds,
      usage: this.resources?.projects,
      host: this.host(),
    };
    const { workspaces, intercepts } = this.listed;
    this.roots = buildTree(workspaces, statuses, intercepts, currentFolderPaths(), extra);
    this.strip = stripOf(this.roots, statuses, extra);
    this.post();
  }

  private failed(e: unknown): void {
    this.roots = [refreshErrorNode(e)];
    this.strip = stripOf([], [], { host: this.host() });
    this.post();
  }
}

/** What the daemon would push, read once: the fallback while the stream is down. */
async function pollCards(): Promise<LiveCards> {
  const { data } = await callTool<{ statuses: WorkspaceStatus[]; infra: InfraStatus }>("status");
  return fromPoll(data, async (name) => {
    const dir = join(workspacesRoot(), name);
    return { lifecycle: lifecycleOf(dir), outputs: await stageOutputs(dir) };
  });
}

/**
 * Where a terminal started, else where its shell is now. A `werkmeister …` command terminal
 * (`feature logs`, `up`) also sits in a workspace folder but is not its session, so it has none.
 */
function terminalCwd(t: vscode.Terminal | undefined): string | undefined {
  if (!t || t.name.startsWith("werkmeister ")) return undefined;
  const cwd = (t.creationOptions as vscode.TerminalOptions).cwd ?? t.shellIntegration?.cwd;
  return typeof cwd === "string" ? cwd : cwd?.fsPath;
}

/** The resolved (default, else only) project's Jira board on its site, or null. File reads only. */
export function currentBoardUrl(): string | null {
  try {
    const p = projectFor();
    return p ? boardUrl(p.scope.site, [p]) : null;
  } catch {
    return null;
  }
}

/** Every folder open in this window — a multi-root workspace has more than one. */
function currentFolderPaths(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
}
