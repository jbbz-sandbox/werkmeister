/**
 * SW-1642: the Review list under the Workspaces cards, and the diffs it opens.
 *
 * Diffs are read through our own read-only file scheme, not the Git extension's: that one serves a
 * file only once its repo is open in Source Control, which most workspaces are not.
 */

import { basename, dirname } from "node:path";
import * as vscode from "vscode";
import { workspacesRoot } from "werkmeister-core/config";
import type { WsNode } from "./build-tree.js";
import { pickWorkspace } from "./commands.js";
import {
  commitLabel,
  dropGoneTicks,
  filesOf,
  loadReview,
  type ReviewCommit,
  type ReviewFile,
  type ReviewRepo,
  readBlob,
  setTicks,
  ticksOf,
} from "./review.js";

type ReviewNode = ReviewRepo | ReviewCommit | ReviewFile;

const SCHEME = "werkmeister-review";
/** The `when` context key that shows the view and its buttons. */
const REVIEWING = "sandbox.reviewing";
const EMPTY = "No commits on this branch yet. Changes that are not committed do not show here.";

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

const STATUS_COLOR: Record<string, string> = {
  A: "gitDecoration.addedResourceForeground",
  D: "gitDecoration.deletedResourceForeground",
  R: "gitDecoration.renamedResourceForeground",
};

const letters: vscode.FileDecorationProvider = {
  provideFileDecoration(uri) {
    if (uri.scheme !== SCHEME) return;
    const { status } = queryOf(uri);
    if (typeof status !== "string") return;
    const color = STATUS_COLOR[status] ?? "gitDecoration.modifiedResourceForeground";
    return new vscode.FileDecoration(status, undefined, new vscode.ThemeColor(color));
  },
};

export class ReviewView implements vscode.TreeDataProvider<ReviewNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly tree: vscode.TreeView<ReviewNode>;
  private readonly disposables: vscode.Disposable[];
  private workspace: { name: string; path: string } | undefined;
  private repos: ReviewRepo[] = [];
  /** Reviewed changes, by change id. */
  private ticks = new Set<string>();
  /** The last file opened from here: its address and its tab's title. */
  private current: { uri: string; title: string } | undefined;

  constructor(private readonly store: vscode.Memento) {
    this.tree = vscode.window.createTreeView("sandboxReview", {
      treeDataProvider: this,
      manageCheckboxStateManually: true,
    });
    const command = vscode.commands.registerCommand;
    this.disposables = [
      this.changed,
      this.tree,
      this.tree.onDidChangeCheckboxState((e) => this.onCheckbox(e.items)),
      vscode.workspace.registerFileSystemProvider(SCHEME, files, {
        isReadonly: true,
        isCaseSensitive: true,
      }),
      vscode.window.registerFileDecorationProvider(letters),
      command("sandbox.reviewCommits", async (node?: WsNode) => {
        const ws = await pickWorkspace(node);
        if (ws) await this.open(ws);
      }),
      command("sandbox.reviewRefresh", () => this.load()),
      command("sandbox.reviewClose", () => this.close()),
      command("sandbox.reviewOpenFile", (f: ReviewFile) => this.openFile(f)),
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

  private async open(ws: { name: string; path: string }): Promise<void> {
    this.workspace = ws;
    this.current = undefined;
    await dropGoneTicks(this.store);
    await this.load();
    await vscode.commands.executeCommand("setContext", REVIEWING, true);
    await vscode.commands.executeCommand("sandboxReview.focus");
  }

  private async close(): Promise<void> {
    this.workspace = undefined;
    this.repos = [];
    await vscode.commands.executeCommand("setContext", REVIEWING, false);
    this.redraw();
  }

  private async load(): Promise<void> {
    const ws = this.workspace;
    if (!ws) return;
    const repos = await loadReview(ws.path);
    // Another workspace was opened, or the review closed, while git ran.
    if (this.workspace !== ws) return;
    this.repos = repos;
    this.redraw();
  }

  private redraw(): void {
    const ws = this.workspace;
    this.ticks = ws ? ticksOf(this.store, ws.path) : new Set();
    const commits = this.repos.flatMap((r) => r.commits);
    const errors = this.repos.flatMap((r) => (r.error ? [`${r.repo}: ${r.error}`] : []));
    const done = commits.filter((c) => c.files.every((f) => this.ticks.has(f.changeId))).length;
    this.tree.description = ws && `${ws.name} · ${done} of ${commits.length}`;
    this.tree.message = errors.join("\n") || (ws && !commits.length ? EMPTY : undefined);
    this.changed.fire();
  }

  getChildren(node?: ReviewNode): ReviewNode[] {
    if (!node) return this.repos.length > 1 ? this.repos : (this.repos[0]?.commits ?? []);
    if (node.kind === "repo") return node.commits;
    return node.kind === "commit" ? node.files : [];
  }

  getParent(node: ReviewNode): ReviewNode | undefined {
    if (node.kind === "file") return node.commit;
    return node.kind === "commit" && this.repos.length > 1 ? node.repo : undefined;
  }

  getTreeItem(node: ReviewNode): vscode.TreeItem {
    if (node.kind === "repo") return this.repoItem(node);
    return node.kind === "commit" ? this.commitItem(node) : this.fileItem(node);
  }

  private repoItem(r: ReviewRepo): vscode.TreeItem {
    const item = new vscode.TreeItem(r.repo, vscode.TreeItemCollapsibleState.Expanded);
    item.id = r.dir;
    const n = r.commits.length;
    item.description = r.error ? "failed" : n === 1 ? "1 commit" : `${n} commits`;
    return item;
  }

  private commitItem(c: ReviewCommit): vscode.TreeItem {
    const { Collapsed, None } = vscode.TreeItemCollapsibleState;
    const item = new vscode.TreeItem(c.subject, c.files.length ? Collapsed : None);
    item.id = `${c.repo.dir}\0${c.sha}`;
    const done = c.files.filter((f) => this.ticks.has(f.changeId)).length;
    item.description = `${done}/${c.files.length}`;
    item.tooltip = `${c.sha.slice(0, 8)}\n${c.message}`;
    if (c.files.length) item.checkboxState = checkbox(done === c.files.length);
    return item;
  }

  private fileItem(f: ReviewFile): vscode.TreeItem {
    const item = new vscode.TreeItem(basename(f.path));
    item.id = `${f.commit.repo.dir}\0${f.commit.sha}\0${f.path}`;
    // Carries the status, which `letters` turns into the coloured letter.
    item.resourceUri = sideUri(f, "after");
    item.iconPath = vscode.ThemeIcon.File;
    const folder = dirname(f.path);
    item.description = folder === "." ? "" : folder;
    item.tooltip = f.path === f.oldPath ? f.path : `${f.oldPath} → ${f.path}`;
    item.checkboxState = checkbox(this.ticks.has(f.changeId));
    item.command = { command: "sandbox.reviewOpenFile", title: "Open Diff", arguments: [f] };
    return item;
  }

  private async onCheckbox(
    items: readonly [ReviewNode, vscode.TreeItemCheckboxState][],
  ): Promise<void> {
    for (const [node, state] of items) {
      const changed = node.kind === "commit" ? node.files : node.kind === "file" ? [node] : [];
      await this.tick(changed, state === vscode.TreeItemCheckboxState.Checked);
    }
  }

  private async tick(changed: ReviewFile[], on: boolean): Promise<void> {
    if (!this.workspace) return;
    await setTicks(this.store, this.workspace.path, changed, on);
    this.redraw();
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
    if (!f && this.current) {
      void vscode.window.showInformationMessage(
        "Can't tell which file of the review this tab shows. Open one from the Review list.",
      );
      return;
    }
    const next = f ? all[all.indexOf(f) + by] : all[0];
    if (next) await this.openFile(next);
    else
      void vscode.window.showInformationMessage(
        by > 0 ? "That was the last file of the review." : "This is the first file of the review.",
      );
  }

  private async openFile(f: ReviewFile): Promise<void> {
    const after = sideUri(f, "after");
    const title = `${basename(f.path)} (${commitLabel(f.commit)})`;
    this.current = { uri: after.toString(), title };
    await vscode.commands.executeCommand("vscode.diff", sideUri(f, "before"), after, title, {
      preview: true,
    });
    // Only when on screen: revealing in a hidden view would pull the side bar back to it.
    if (this.tree.visible) await this.tree.reveal(f, { select: true, focus: false });
  }
}

const checkbox = (on: boolean) =>
  on ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
