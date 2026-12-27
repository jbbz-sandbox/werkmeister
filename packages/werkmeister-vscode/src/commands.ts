import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import { basename, join } from "node:path";
import * as vscode from "vscode";
import { childEnv, lifecycleOf, listWorkspaces, resolveSandboxBin } from "werkmeister-core";
import { DOT_DIR, getReposRoot, workspacesRoot } from "werkmeister-core/config";
import { callTool } from "werkmeister-core/daemon_client";
import { DASHBOARD, status as webStatus } from "werkmeister-core/web_servers";
import { ARGV, LIFECYCLE } from "./argv.js";
import type { WsNode } from "./build-tree.js";
import {
  focusMasterControl,
  focusSessionTerminal,
  openSessionTerminal,
  startWorkTerminal,
} from "./harness/claude/terminals.js";
import { showLogs } from "./logs.js";
import { runInTerminal, runTask } from "./terminal.js";
import { currentBoardUrl, type WorkspacesView } from "./view.js";

export { ALL_ARGV, ARGV } from "./argv.js";

/**
 * The workspace a command should act on: the tree node it was invoked from, or —
 * when invoked from the palette with no node — whichever the user picks.
 */
async function pickWorkspace(node?: WsNode): Promise<{ name: string; path: string } | null> {
  if (node?.workspace) return { name: node.workspace.name, path: node.workspace.path };
  let listed: Awaited<ReturnType<typeof listWorkspaces>>;
  try {
    listed = await listWorkspaces();
  } catch (e) {
    void vscode.window.showErrorMessage((e as Error).message);
    return null;
  }
  if (!listed.workspaces.length) {
    void vscode.window.showInformationMessage(`No workspaces found under ${listed.root}.`);
    return null;
  }
  const choice = await vscode.window.showQuickPick(
    listed.workspaces.map((w) => ({
      label: w.name,
      description: w.issueId ?? "",
      detail: w.path,
      ws: w,
    })),
    { placeHolder: "Select a workspace" },
  );
  return choice ? { name: choice.ws.name, path: choice.ws.path } : null;
}

/** Lazily created so it doesn't clutter the Output dropdown until something fails. */
let outputChannel: vscode.OutputChannel | undefined;

function getOutputChannel(): vscode.OutputChannel {
  if (!outputChannel) outputChannel = vscode.window.createOutputChannel("Werkmeister Workspaces");
  return outputChannel;
}

export function disposeOutputChannel(): void {
  outputChannel?.dispose();
  outputChannel = undefined;
}

/** Open a workspace's folder in a new window. */
async function openWorkspace(node?: WsNode): Promise<void> {
  const ws = await pickWorkspace(node);
  if (!ws) return;
  await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(ws.path), {
    forceNewWindow: true,
  });
}

/**
 * Make a workspace this window's *first* folder, adding it if it isn't open yet
 * and moving it up if it is. First place is load-bearing, not cosmetic: the
 * Claude Code extension reads CLAUDE.md from folder 0, so switching without
 * reordering leaves it reading the wrong workspace's instructions.
 */
async function switchWorkspace(node?: WsNode): Promise<void> {
  const ws = await pickWorkspace(node);
  if (!ws) return;
  const uri = vscode.Uri.file(ws.path);
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders[0]?.uri.fsPath === uri.fsPath) return;

  // One splice over the whole list: updateWorkspaceFolders may only be called
  // once per event loop turn, so add-and-reorder has to be a single call.
  // A name survives only if passed back, so custom-labelled folders of a
  // multi-root `.code-workspace` would be renamed by every switch.
  const rest = folders
    .filter((f) => f.uri.fsPath !== uri.fsPath)
    .map((f) =>
      f.name === basename(f.uri.fsPath) ? { uri: f.uri } : { uri: f.uri, name: f.name },
    );
  const ok = vscode.workspace.updateWorkspaceFolders(0, folders.length, { uri }, ...rest);
  if (!ok) void vscode.window.showErrorMessage(`Could not open ${ws.name} in this window.`);
}

/** A git checkout under `paths.repos_root` — the set `werkmeister registry sync` reads fragments from. */
async function pickRepo(): Promise<string | null> {
  const root = getReposRoot();
  let names: string[];
  try {
    names = fs
      .readdirSync(root)
      .filter((n) => fs.existsSync(join(root, n, ".git")))
      .sort();
  } catch (e) {
    void vscode.window.showErrorMessage((e as Error).message);
    return null;
  }
  if (!names.length) {
    void vscode.window.showInformationMessage(`No git repos found under ${root}.`);
    return null;
  }
  const choice = await vscode.window.showQuickPick(
    names.map((n) => ({
      label: n,
      description: fs.existsSync(join(root, n, DOT_DIR, "services.yaml"))
        ? "has services.yaml"
        : "",
      path: join(root, n),
    })),
    { placeHolder: "Select a repo to detect services in" },
  );
  return choice?.path ?? null;
}

async function sessionIn(node: WsNode | undefined, mode: "new" | "continue"): Promise<void> {
  const ws = await pickWorkspace(node);
  // Continue brings a live session terminal forward rather than starting a second Claude (SW-693).
  if (!ws) return;
  if (mode === "continue") await focusSessionTerminal(ws);
  else openSessionTerminal(ws, mode);
}

/** Close out (no reason) or abandon (with one) through the daemon's `close-out` tool. */
async function endWorkspace(
  provider: WorkspacesView,
  ws: { name: string; path: string },
  abandon?: string,
): Promise<void> {
  const channel = getOutputChannel();
  try {
    // Not cancellable: this commits/pushes every worktree branch then tears
    // down containers and deletes the directory — interrupting a partial
    // teardown is worse than waiting out the (up to minutes-long) call.
    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `${abandon ? "Abandoning" : "Closing out"} workspace '${ws.name}'…`,
        cancellable: false,
      },
      async () =>
        (
          await callTool<{ command: string; output: string; path: string }>(
            "close-out",
            { workspace: ws.name, ...(abandon ? { abandon } : {}) },
            { timeoutMs: 15 * 60_000 },
          )
        ).data,
    );
    // VS Code can't reach the desktop app's sessions; the output names the terminal ones to /exit.
    channel.appendLine(`${result.command}\n${result.output}`);
    void vscode.window.showInformationMessage(
      `Closed out ${result.path}. Archive its desktop Claude sessions from the sidebar.`,
    );
    provider.refresh();
  } catch (e) {
    // werkmeister-core's failure message is a multi-line report (which branch
    // failed to push, which PR is unshipped) — a toast squeezes it onto one
    // line, so the full text goes to the output channel and the toast points there.
    channel.appendLine((e as Error).message);
    channel.show();
    void vscode.window.showErrorMessage(
      `Failed to close out workspace '${ws.name}' — see the "Werkmeister Workspaces" output channel for details.`,
    );
  }
}

export function registerCommands(provider: WorkspacesView): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand("sandbox.refresh", () => provider.refresh()),

    // Deliberately not werkmeister-core's openWorkspace(), which shells out to the
    // `code` CLI — from inside VS Code the native command is direct and can't
    // fail on a missing `code` binary.
    vscode.commands.registerCommand("sandbox.open", openWorkspace),
    vscode.commands.registerCommand("sandbox.switch", switchWorkspace),

    vscode.commands.registerCommand("sandbox.openIssue", async (node?: WsNode) => {
      const url = node?.workspace?.issueUrl;
      if (!url) {
        void vscode.window.showInformationMessage("This workspace has no issue.");
        return;
      }
      await vscode.env.openExternal(vscode.Uri.parse(url));
    }),

    vscode.commands.registerCommand("sandbox.configure", async () => {
      await vscode.commands.executeCommand("workbench.action.openSettings", "sandbox."); // name-check: ignore
    }),

    ...LIFECYCLE.map((action) =>
      vscode.commands.registerCommand(
        `sandbox.${action}` /* name-check: ignore */,
        async (node?: WsNode) => {
          const ws = await pickWorkspace(node);
          if (!ws) return;
          await runTask(ARGV.lifecycle(action), ws.path, ws.name);
        },
      ),
    ),

    vscode.commands.registerCommand("sandbox.toggleIntercept", async (node?: WsNode) => {
      const svc = node?.service;
      if (!svc) return;
      const channel = getOutputChannel();
      try {
        const { text } = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `${svc.leave ? "Leaving" : "Starting"} intercept of ${svc.name}…`,
          },
          () =>
            callTool("intercept", {
              workspace: basename(svc.workspacePath),
              action: svc.leave ? "leave" : "start",
              service: svc.name,
            }),
        );
        channel.appendLine(text);
      } catch (e) {
        channel.appendLine((e as Error).message);
        channel.show();
        void vscode.window.showErrorMessage(
          `Intercept of ${svc.name} failed — see the "Werkmeister Workspaces" output channel.`,
        );
      }
      provider.refresh();
    }),

    // Menu-only (see commandPalette below): the feature is only known from a
    // tree node — there is nothing for a bare palette invocation to pass.
    //
    // Unlike its siblings this does not shell out to `werkmeister feature logs`. That
    // command ends in `proc.run` (spawnSync, `stdio: "inherit"`), so nothing
    // here could read its output, and killing it would leave its `docker
    // compose` grandchild tailing. See logs.ts.
    vscode.commands.registerCommand("sandbox.logs", (node?: WsNode) => {
      if (!node) return;
      // A service node scopes the logs to itself; a workspace node tails them all.
      // By directory name: the daemon resolves a feature name with a blocking `docker ps`.
      if (node.service?.feature) {
        showLogs(basename(node.service.workspacePath), node.service.name);
        return;
      }
      if (node.workspace?.feature) {
        showLogs(node.workspace.name, null);
        return;
      }
      const name = node.workspace?.name ?? node.service?.name ?? "this workspace";
      void vscode.window.showWarningMessage(
        `Could not determine the feature name for '${name}' — is it initialised?`,
      );
    }),

    // The CLI's own interactive wizard does all the prompting (issue ID
    // included); a VS Code terminal is a TTY, so there is nothing to reimplement.
    // From the workspaces root, not ~, whose name became the feature default (SW-51).
    vscode.commands.registerCommand("sandbox.newWorkspace", async () => {
      const root = workspacesRoot();
      fs.mkdirSync(root, { recursive: true });
      await runInTerminal(ARGV.newWorkspace, root, "workspace");
    }),

    // `werkmeister feature open` blocks for the whole lifetime of the Chrome window (Ctrl-C
    // is how you close it), so it gets its own detached process rather than
    // occupying the shared terminal.
    // ponytail: fire-and-forget — a launch failure after spawn is invisible.
    // Add a status check if that ever matters.
    vscode.commands.registerCommand("sandbox.openFeature", async (node?: WsNode) => {
      const ws = await pickWorkspace(node);
      if (!ws) return;
      let bin: string;
      try {
        bin = await resolveSandboxBin();
      } catch (e) {
        void vscode.window.showErrorMessage((e as Error).message);
        return;
      }
      const child = spawn(bin, ARGV.openFeature, {
        cwd: ws.path,
        detached: true,
        stdio: "ignore",
        env: childEnv(),
      });
      child.on(
        "error",
        (e) => void vscode.window.showErrorMessage(`werkmeister feature open: ${e.message}`),
      );
      child.unref();
      void vscode.window.showInformationMessage(`Opening a tagged browser for '${ws.name}'…`);
    }),

    // The CLI prompts for the Claude assist and before writing, so its task comes
    // forward with focus (mayPrompt) rather than being reimplemented here.
    vscode.commands.registerCommand("sandbox.detect", async () => {
      const repo = await pickRepo();
      if (repo) await runTask(ARGV.detect(repo), repo, basename(repo));
    }),

    vscode.commands.registerCommand("sandbox.registrySync", async () => {
      await runTask(ARGV.registrySync, getReposRoot(), "registry");
    }),

    // SW-55 splits #160's one verb back in two, as every surface shows them:
    // ✓ Close out once every PR settled, ✕ Abandon… with a reason otherwise.
    vscode.commands.registerCommand("sandbox.closeOut", async (node?: WsNode) => {
      const ws = await pickWorkspace(node);
      if (!ws) return;
      const state = lifecycleOf(ws.path).state;
      if (state !== "shipped" && state !== "abandoned" && state !== "closed-out") {
        const pick = await vscode.window.showWarningMessage(
          `'${ws.name}' is ${state}, not shipped. Close out needs every PR shipped or closed.`,
          "✕ Abandon…",
        );
        if (pick) await vscode.commands.executeCommand("sandbox.abandon", { workspace: ws });
        return;
      }
      const confirm = await vscode.window.showWarningMessage(
        `Close out workspace '${ws.name}'?`,
        {
          modal: true,
          detail: `Closes the issue, writes closeout.md, pushes every branch, tears down containers, deletes ${ws.path}, then deletes the merged branches.`,
        },
        "Close out",
      );
      if (confirm === "Close out") await endWorkspace(provider, ws);
    }),

    vscode.commands.registerCommand("sandbox.abandon", async (node?: WsNode) => {
      const ws = await pickWorkspace(node);
      if (!ws) return;
      const reason = (
        await vscode.window.showInputBox({
          title: `Abandon workspace '${ws.name}'`,
          prompt: "Why abandon it? Recorded in closeout.md and the PR files.",
          ignoreFocusOut: true,
        })
      )?.trim();
      if (!reason) return;
      const confirm = await vscode.window.showWarningMessage(
        `Abandon workspace '${ws.name}'?`,
        {
          modal: true,
          detail: `Records the reason, pushes and keeps every branch with commits of its own, tears down containers and deletes ${ws.path}. Untracked files and a branch with nothing of its own are saved under the werkmeister home instead. The delete is aborted if any push fails.`,
        },
        "Abandon",
      );
      if (confirm === "Abandon") await endWorkspace(provider, ws, reason);
    }),

    vscode.commands.registerCommand("sandbox.continue", (node?: WsNode) =>
      sessionIn(node, "continue"),
    ),
    vscode.commands.registerCommand("sandbox.newSession", (node?: WsNode) =>
      sessionIn(node, "new"),
    ),

    vscode.commands.registerCommand("sandbox.openTerminal", async (node?: WsNode) => {
      const ws = await pickWorkspace(node);
      if (ws) await focusSessionTerminal(ws);
    }),
    vscode.commands.registerCommand("sandbox.startWork", async (node?: WsNode) => {
      const ws = await pickWorkspace(node);
      if (!ws) return;
      try {
        await startWorkTerminal(ws);
      } catch (e) {
        void vscode.window.showErrorMessage(`werkmeister: ${(e as Error).message}`);
      }
    }),
    vscode.commands.registerCommand("sandbox.dashboard", async () => {
      const dashboard = await webStatus(DASHBOARD);
      if (dashboard.healthy) {
        await vscode.env.openExternal(vscode.Uri.parse(dashboard.url));
        return;
      }
      const pick = await vscode.window.showInformationMessage(
        "The werkmeister dashboard is not running.",
        "⚡ Connect infra",
      );
      if (pick) await vscode.commands.executeCommand("sandbox.connect");
    }),
    vscode.commands.registerCommand("sandbox.openBoard", async () => {
      const url = currentBoardUrl();
      if (url) {
        await vscode.env.openExternal(vscode.Uri.parse(url));
        return;
      }
      void vscode.window.showInformationMessage(
        "No Jira board set: add `board: { id, ready }` to your project under `projects:` in ~/.werkmeister/config.yaml.",
      );
    }),
    vscode.commands.registerCommand("sandbox.masterControl", () => {
      const root = workspacesRoot();
      fs.mkdirSync(root, { recursive: true });
      focusMasterControl(root);
    }),

    vscode.commands.registerCommand("sandbox.refreshPrs", () => provider.refreshPrs()),

    // Menu-only: a PR row carries its URL, a workspace row the PRs last fetched.
    vscode.commands.registerCommand("sandbox.openPr", async (node?: WsNode) => {
      const prs = node?.pr
        ? [{ ref: node.pr.url, url: node.pr.url }]
        : (node?.workspace?.prs ?? []);
      if (!prs.length) {
        void vscode.window.showInformationMessage("No PR yet. Try ↻ Refresh PRs.");
        return;
      }
      const pick =
        prs.length === 1
          ? prs[0]
          : await vscode.window.showQuickPick(
              prs.map((p) => ({ label: p.ref, detail: p.url, url: p.url })),
              { placeHolder: "Select a PR to open" },
            );
      if (pick) await vscode.env.openExternal(vscode.Uri.parse(pick.url));
    }),

    // SW-1508: a card link sends only an index; stage and file come from the host's own readdir.
    vscode.commands.registerCommand(
      "sandbox.openStageOutput",
      async (node?: WsNode, index?: number) => {
        const o = index === undefined ? undefined : node?.card?.outputs[index];
        if (!o || !node?.workspace) return;
        await vscode.commands.executeCommand(
          "vscode.open",
          vscode.Uri.file(join(node.workspace.path, "stages", o.stage, "output", o.file)),
        );
      },
    ),

    vscode.commands.registerCommand("sandbox.legend", () => provider.toggleLegend()),
    vscode.commands.registerCommand("sandbox.hideMerged", () => provider.setHideMerged(true)),
    vscode.commands.registerCommand("sandbox.showMerged", () => provider.setHideMerged(false)),

    vscode.commands.registerCommand("sandbox.connect", async () => {
      await runInTerminal(ARGV.connect, os.homedir(), "infra connect");
    }),
  ];
}
