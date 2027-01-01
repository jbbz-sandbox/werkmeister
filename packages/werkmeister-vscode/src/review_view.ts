/**
 * SW-1642: the review a workspace's card shows (SW-1749), and the diffs it opens.
 *
 * Diffs are read through our own read-only file scheme, not the Git extension's: that one serves a
 * file only once its repo is open in Source Control, which most workspaces are not.
 */

import { basename } from "node:path";
import * as vscode from "vscode";
import { workspacesRoot } from "werkmeister-core/config";
import type { WsNode } from "./build-tree.js";
import type { CardReview, REVIEW_CLICKS } from "./cards.js";
import { pickWorkspace } from "./commands.js";
import {
  BranchReviews,
  commitLabel,
  dropGoneTicks,
  filesOf,
  hasReview,
  type ReviewFile,
  type ReviewRepo,
  readBlob,
  rowKey,
  setTicks,
  statusColor,
  ticksOf,
} from "./review.js";

const SCHEME = "werkmeister-review";
/** The `when` context key that shows ‹ › ✓ and their palette entries. */
const REVIEWING = "sandbox.reviewing";

/** The commit is in the address so the same change in two commits is two tabs. */
function sideUri(f: ReviewFile, side: "before" | "after"): vscode.Uri {
  return vscode.Uri.from({
    scheme: SCHEME,
    path: `/${side === "before" ? f.oldPath : f.path}`,
    query: JSON.stringify({
      dir: f.commit.repo.dir,
      oid: f[side],
      mode: f.modes[side],
      commit: f.commit.sha,
      status: side === "after" ? f.status : undefined,
    }),
  });
}

/** An address from anywhere: anything but an object reads as an empty one, which readBlob refuses. */
function queryOf(uri: vscode.Uri): Record<string, unknown> {
  try {
    return Object(JSON.parse(uri.query));
  } catch {
    return {};
  }
}

async function readSide(uri: vscode.Uri): Promise<Buffer> {
  const { dir, oid, mode } = queryOf(uri);
  try {
    return await readBlob(workspacesRoot(), dir, oid, mode);
  } catch {
    throw vscode.FileSystemError.FileNotFound(uri);
  }
}

function readOnly(): never {
  throw vscode.FileSystemError.NoPermissions("A reviewed commit is read-only");
}

const files: vscode.FileSystemProvider = {
  // A blob never changes.
  onDidChangeFile: new vscode.EventEmitter<vscode.FileChangeEvent[]>().event,
  watch: () => new vscode.Disposable(() => {}),
  stat: async (uri) => ({
    type: vscode.FileType.File,
    ctime: 0,
    mtime: 0,
    size: (await readSide(uri)).length,
  }),
  readFile: readSide,
  readDirectory: () => [],
  createDirectory: readOnly,
  writeFile: readOnly,
  delete: readOnly,
  rename: readOnly,
};

const letters: vscode.FileDecorationProvider = {
  provideFileDecoration(uri) {
    if (uri.scheme !== SCHEME) return;
    const { status } = queryOf(uri);
    if (typeof status !== "string") return;
    return new vscode.FileDecoration(status, undefined, new vscode.ThemeColor(statusColor(status)));
  },
};

interface Workspace {
  name: string;
  path: string;
}

export class ReviewView implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  /** Fires when the cards have to draw their reviews again. */
  readonly onDidChange = this.changed.event;
  private readonly disposables: vscode.Disposable[];
  private readonly reviews = new BranchReviews();
  /** The one open review's workspace. */
  private workspace: Workspace | undefined;
  /** The review git is being read for, so a slower earlier click can't win. */
  private opening: Workspace | undefined;
  /** The commits of the open review that show their files, by row key. */
  private readonly openCommits = new Set<string>();
  /** The last file opened from here: its row, its address and its tab's title. */
  private current: { key: string; uri: string; title: string } | undefined;

  constructor(private readonly store: vscode.Memento) {
    const command = vscode.commands.registerCommand;
    this.disposables = [
      this.changed,
      vscode.workspace.registerFileSystemProvider(SCHEME, files, {
        isReadonly: true,
        isCaseSensitive: true,
      }),
      vscode.window.registerFileDecorationProvider(letters),
      command("sandbox.reviewCommits", async (node?: WsNode) => {
        const ws = await pickWorkspace(node);
        if (ws && (await this.open(ws)))
          await vscode.commands.executeCommand("sandboxWorkspaces.focus");
      }),
      command("sandbox.reviewPrevFile", () => this.step(-1)),
      command("sandbox.reviewNextFile", () => this.step(1)),
      command("sandbox.reviewTickNext", async () => {
        const f = this.currentFile();
        if (f) await this.tick([f], true);
        await this.step(1, f);
      }),
    ];
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }

  private get repos(): ReviewRepo[] {
    return (this.workspace && this.reviews.repos.get(this.workspace.path)) ?? [];
  }

  /** What each card draws, by workspace path. */
  cards(): Map<string, CardReview> {
    return new Map(
      [...this.reviews.repos].map(([path, repos]) => [
        path,
        {
          repos,
          ticks: ticksOf(this.store, path),
          open: path === this.workspace?.path,
          openCommits: this.openCommits,
          current: this.current?.key,
        },
      ]),
    );
  }

  /** Looks for branches that moved; see {@link BranchReviews.check}. */
  async check(workspaces: string[], all = false): Promise<void> {
    if (!(await this.reviews.check(workspaces, all))) return;
    if (this.workspace && !hasReview(this.repos)) this.close(this.workspace.path);
    else this.changed.fire();
  }

  /** A click on the review of *ws*'s card; a *key* that names no row of the open review does nothing. */
  async click(cmd: (typeof REVIEW_CLICKS)[number], ws: Workspace, key?: string): Promise<void> {
    if (cmd === "review") {
      if (!this.close(ws.path)) await this.open(ws);
      return;
    }
    if (ws.path !== this.workspace?.path) return;
    const commits = this.repos.flatMap((r) => r.commits);
    const row = [...commits, ...filesOf(this.repos)].find((n) => rowKey(n) === key);
    if (!row) return;
    if (cmd === "review-tick") {
      const changed = row.kind === "commit" ? row.files : [row];
      const ticks = ticksOf(this.store, ws.path);
      await this.tick(changed, !changed.every((f) => ticks.has(f.changeId)));
    } else if (cmd === "review-file" && row.kind === "file") {
      await this.openFile(row);
    } else if (cmd === "review-commit" && row.kind === "commit") {
      if (!this.openCommits.delete(rowKey(row))) this.openCommits.add(rowKey(row));
      this.changed.fire();
    }
  }

  /** Closes the review of the workspace at *path*; false when it was not open. */
  close(path: string): boolean {
    if (this.workspace?.path !== path) return false;
    this.workspace = undefined;
    void vscode.commands.executeCommand("setContext", REVIEWING, false);
    this.changed.fire();
    return true;
  }

  /** Reads git first, so the list is never an old one. False when there was nothing to open. */
  private async open(ws: Workspace): Promise<boolean> {
    this.opening = ws;
    await dropGoneTicks(this.store);
    await this.reviews.read(ws.path);
    if (this.opening !== ws) return false;
    if (!hasReview(this.reviews.repos.get(ws.path))) {
      void vscode.window.showInformationMessage(
        `No commits to review in ${ws.name}. Changes that are not committed do not count.`,
      );
      if (!this.close(ws.path)) this.changed.fire();
      return false;
    }
    this.workspace = ws;
    this.current = undefined;
    this.openCommits.clear();
    await vscode.commands.executeCommand("setContext", REVIEWING, true);
    this.changed.fire();
    return true;
  }

  private async tick(changed: ReviewFile[], on: boolean): Promise<void> {
    if (!this.workspace) return;
    await setTicks(this.store, this.workspace.path, changed, on);
    this.changed.fire();
  }

  /**
   * The file in the diff in front, never another one, or ✓ would tick a file nobody sees. An image diff's tab
   * names no file, only its title, so there it is the last one opened, if the titles match.
   * shortcut: two kept image tabs with one name and ticket look alike; use the tab's input once VS Code gives it.
   */
  private currentFile(): ReviewFile | undefined {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    const front =
      tab?.input instanceof vscode.TabInputTextDiff
        ? tab.input.modified.toString()
        : tab?.label === this.current?.title && this.current?.uri;
    return filesOf(this.repos).find((f) => sideUri(f, "after").toString() === front);
  }

  private async step(by: 1 | -1, f = this.currentFile()): Promise<void> {
    const all = filesOf(this.repos);
    // By key: a check may have read the branch again since *f* was found.
    const at = f ? all.findIndex((x) => rowKey(x) === rowKey(f)) : -1;
    if (at < 0 && this.current) {
      void vscode.window.showInformationMessage(
        "Can't tell which file of the review this tab shows. Open one from the review on the card.",
      );
      return;
    }
    const next = at < 0 ? all[0] : all[at + by];
    if (next) await this.openFile(next);
    else
      void vscode.window.showInformationMessage(
        by > 0 ? "That was the last file of the review." : "This is the first file of the review.",
      );
  }

  private async openFile(f: ReviewFile): Promise<void> {
    const after = sideUri(f, "after");
    const title = `${basename(f.path)} (${commitLabel(f.commit)})`;
    this.current = { key: rowKey(f), uri: after.toString(), title };
    this.openCommits.add(rowKey(f.commit));
    this.changed.fire();
    await vscode.commands.executeCommand("vscode.diff", sideUri(f, "before"), after, title, {
      preview: true,
    });
  }
}
