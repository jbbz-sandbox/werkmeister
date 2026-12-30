/** A workspace session in a VS Code terminal (SW-187; every harness through its adapter since SW-1465): Continue, New Session and the URI handler. */
import * as fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import { listWorkspaces, reconcileLaunch, startArgs, tmuxAttachCommand } from "werkmeister-core";
import { sessionsFull } from "werkmeister-core/budget_status";
import { harness } from "werkmeister-core/harness";
import { harnessFor, harnessIdOf } from "werkmeister-core/harness_layout";
import { FOREMAN, isForemanTerminal } from "../../build-tree.js";
import { trackSessionTerminal } from "../../terminal.js";
import { liveSessionTerminal, parseLaunchUri, type SessionMode, sessionTabName } from "./uri.js";

/**
 * A Claude session never exits, so it gets its own terminal rather than a
 * pooled `werkmeister` one it would hold busy forever.
 */
export function openClaudeTerminal(ws: { name: string; path: string }, command: string): void {
  const term = vscode.window.createTerminal({
    name: sessionTabName(ws.name),
    cwd: ws.path,
    iconPath: new vscode.ThemeIcon("terminal"),
  });
  trackSessionTerminal(term, ws.path);
  term.sendText(command, true);
  term.show();
}

/** `vscode://jbbz.werkmeister-vscode/…` from werkmeister-core's claude-resume / pr-reconcile (SW-195). */
export function registerClaudeUriHandler(): vscode.Disposable {
  return vscode.window.registerUriHandler({
    handleUri: async (uri) => {
      try {
        const name = new URLSearchParams(uri.query).get("workspace");
        const ws = name
          ? (await listWorkspaces()).workspaces.find((w) => w.name === name)
          : undefined;
        const adapter = ws ? harnessFor(ws.path) : harness();
        const launch = parseLaunchUri(
          uri.path,
          uri.query,
          (id, prompt, opts) => adapter.resumeCommand(id, null, prompt, opts),
          ws?.name,
        );
        if (launch.kind === "reconcile") {
          const { dir, command } = reconcileLaunch(launch.slug);
          // Core wrote the context file there before opening the URI; a bare slug has nothing to run.
          if (!fs.existsSync(dir)) throw new Error(`No reconcile session at ${dir}`);
          const term = vscode.window.createTerminal({
            name: `claude reconcile ${launch.slug}`,
            cwd: dir,
          });
          term.sendText(command, true);
          term.show(true); // background, like the Terminal.app launch
          return;
        }
        if (!ws) throw new Error(`No workspace named ${JSON.stringify(launch.workspace)}`);
        openClaudeTerminal({ name: ws.name, path: ws.path }, launch.command);
      } catch (e) {
        void vscode.window.showErrorMessage(`werkmeister: ${(e as Error).message}`);
      }
    },
  });
}

/**
 * Continue and the card's Open terminal: the workspace's live session terminal if this window has one, else a new one
 * attached to its tmux session (SW-1609), else Continue in a new one.
 */
export async function focusSessionTerminal(ws: { name: string; path: string }): Promise<void> {
  // Before the terminals are read: a second press during this wait must find the first one's terminal.
  const attach = await tmuxAttachCommand(ws.name);
  const open = liveSessionTerminal(vscode.window.terminals, ws.name, harnessIdOf(ws.path));
  if (open) open.show();
  else if (attach) openClaudeTerminal(ws, attach);
  else openSessionTerminal(ws, "continue");
}

/**
 * The card's ▶ Start work: a new session given the run's starting prompt, the one the pane's
 * ▶ Start work and `werkmeister workspace prompt --args` build (SW-153), on the workspace's model.
 */
export async function startWorkTerminal(ws: { name: string; path: string }): Promise<void> {
  const [a, full] = await Promise.all([
    startArgs(ws.path),
    // Only a warning (SW-1485): a count that fails or takes over 5 s must not hold the start.
    Promise.race([sessionsFull(ws.path).catch(() => null), delay(5000, null)]),
  ]);
  if (full)
    void vscode.window.showWarningMessage(
      `werkmeister: ${full.live} of ${full.limit} sessions are already running (budget.sessions): this start goes over the limit.`,
    );
  const command = harnessFor(ws.path).resumeCommand(
    null,
    a.model ?? null,
    `${a.prompt}\n\n${a.background}`,
  );
  openClaudeTerminal(ws, command);
}

/**
 * The chat at the workspaces root, where triage and next-wave run: focus it, else start one there.
 * A chat started by hand has no name of ours, so after the name it is any terminal whose shell sits
 * at the root, bar the `werkmeister …` command terminals that run there (the New Workspace wizard).
 * shortcut: a plain shell left at the root is focused too; the cwd needs shell integration.
 */
export function focusMasterControl(root: string): void {
  const all = vscode.window.terminals;
  const open =
    all.find((t) => isForemanTerminal(t.name)) ??
    all.find((t) => t.shellIntegration?.cwd?.fsPath === root && !t.name.startsWith("werkmeister "));
  if (open) {
    open.show();
    return;
  }
  const term = vscode.window.createTerminal({
    name: FOREMAN,
    cwd: root,
    iconPath: new vscode.ThemeIcon("circuit-board"),
  });
  term.sendText(harness().resumeCommand(null, null, undefined, { last: true }), true);
  term.show();
}

/** Continue / New Session in the workspace's own harness (SW-384). */
export function openSessionTerminal(
  ws: { name: string; path: string },
  mode: Exclude<SessionMode, "resume">,
): void {
  const command = harnessFor(ws.path).resumeCommand(null, null, undefined, {
    last: mode === "continue",
  });
  openClaudeTerminal(ws, command);
}
