/** A workspace session in a VS Code terminal (SW-187; every harness through its adapter since SW-1465): Continue, New Session and the URI handler. */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import * as vscode from "vscode";
import {
  listWorkspaces,
  reconcileLaunch,
  sessionLive,
  startArgs,
  tmuxAttachCommand,
  tmuxSessionPids,
} from "werkmeister-core";
import { readSessions, sessionHolder } from "werkmeister-core/agent_state";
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
  launched.set(term, { at: Date.now(), command });
  term.sendText(command, true);
  term.show();
}

/** What each session terminal was opened with: until its shell has started the command, it looks like one whose session exited. */
const launched = new WeakMap<vscode.Terminal, { at: number; command: string }>();
const LAUNCH_MS = 15_000;
/** The command *t* was opened with, while its shell may not have started it yet. */
const starting = (t: vscode.Terminal) => {
  const l = launched.get(t);
  return l && Date.now() - l.at <= LAUNCH_MS ? l.command : undefined;
};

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
        if (launch.kind === "focus") {
          await focusSessionTerminal(ws);
          return;
        }
        const q = new URLSearchParams(uri.query);
        if (q.get("mode") === "new") {
          openClaudeTerminal(ws, launch.command);
          return;
        }
        const session = q.get("mode") === "resume" ? q.get("session") : null;
        const found = await focusSessionTerminal(ws, launch.command, session);
        if (found !== "started")
          await warnNotRun(ws.name, found === "other" ? session : null, q.get("prompt"));
      } catch (e) {
        void vscode.window.showErrorMessage(`werkmeister: ${(e as Error).message}`);
      }
    },
  });
}

/** Say what a resume link asked for and did not get, because a session was already running. */
async function warnNotRun(ws: string, session: string | null, prompt: string | null) {
  const missed: string[] = [];
  if (session) missed.push(`session ${session} was not opened`);
  if (prompt) missed.push("the message was not sent");
  if (!missed.length) return;
  const copy = "Copy message";
  const pick = await vscode.window.showWarningMessage(
    `werkmeister: ${ws} already has a session running, so ${missed.join(" and ")}.`,
    ...(prompt ? [copy] : []),
  );
  if (prompt && pick === copy) await vscode.env.clipboard.writeText(prompt);
}

/**
 * What runs in a session terminal: a harness, or tmux showing one.
 * shortcut: a list, as no adapter names its program; add a new harness's here, or its tabs read as ended.
 */
const SESSION_PROGRAM = /(^|[\s/])(claude|codex|opencode|grok|tmux)(\s|$)/;

/** Every process, or null when `ps` fails: that is "unknown", not "none running". */
async function processes(): Promise<{ pid: number; ppid: number; args: string }[] | null> {
  try {
    const { stdout } = await promisify(execFile)("ps", ["-axo", "pid=,ppid=,args="], {
      timeout: 2_000,
      maxBuffer: 16 * 1024 * 1024, // args hold whole starting prompts
    });
    return [...stdout.matchAll(/^\s*(\d+)\s+(\d+)\s+(.*)$/gm)].map((m) => ({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      args: m[3],
    }));
  } catch {
    return null;
  }
}

/**
 * Continue, the card's Open terminal, and the focus and resume links (SW-496): the terminal the workspace's session
 * runs in if this window has it, else a new one attached to its tmux session (SW-1609), else a warning when it runs
 * outside this window, else *command* (Continue) in a new one. With *session*, that session's terminal comes first,
 * or its tmux session when it runs there (SW-1748).
 * "started": *command* was run. Otherwise a session was already running: "other" when it is known not to be *session*.
 */
export async function focusSessionTerminal(
  ws: { name: string; path: string },
  command = sessionCommand(ws, "continue"),
  session: string | null = null,
): Promise<"started" | "running" | "other"> {
  const attach = await tmuxAttachCommand(ws.name);
  const tmuxPids = session && attach ? await tmuxSessionPids(ws.name) : [];
  const holder = sessionHolder(ws.path, null);
  // As of 0, so none is left out for its age: a session silent for a day may still run, and `ps` says so below.
  const records = readSessions(ws.path, 0);
  const askedPid = session ? records[session]?.pid : undefined;
  // shortcut: core's `ps` and `lsof` may hang for minutes, so past 5 s a session with no record counts as none;
  // give the search its own timeout in core if a second session ever starts that way.
  const live =
    holder !== null || (await Promise.race([sessionLive(ws.path), delay(5_000, null)])) !== null;
  const ps = await processes();
  const shells = new Map(
    await Promise.all(
      vscode.window.terminals.map(
        // A terminal whose shell never started may never report a pid.
        async (t) => [t, await Promise.race([t.processId, delay(1_000, undefined)])] as const,
      ),
    ),
  );

  // No await from here on: a second press must find the terminal the first one opened.
  const parents = new Map(ps?.map((p) => [p.pid, p.ppid]));
  // Any depth: `exec claude` is the tab's own process, and npm's `codex` runs under `node` under the shell.
  const under = (pid: number, root: number | undefined) => {
    for (let p: number | undefined = pid; p && root; p = parents.get(p))
      if (p === root) return true;
    return false;
  };
  const runsIn = (t: vscode.Terminal, pid: number) => under(pid, shells.get(t));
  const idle = (t: vscode.Terminal) =>
    ps !== null &&
    shells.get(t) !== undefined &&
    starting(t) === undefined &&
    !ps.some((p) => SESSION_PROGRAM.test(p.args) && runsIn(t, p.pid));
  const all = vscode.window.terminals;
  // A crashed session's pid may belong to another program by now. Undefined when `ps` failed.
  const runs = (pid: number | undefined) =>
    ps?.some((p) => p.pid === pid && SESSION_PROGRAM.test(p.args));
  const askedRuns = runs(askedPid);
  const asked = all.find((t) => askedPid && askedRuns && runsIn(t, askedPid));
  const askedInTmux = askedPid && askedRuns && tmuxPids.some((p) => under(askedPid, p));
  const held = all.find((t) => holder && runsIn(t, holder.pid));
  const open = askedInTmux
    ? all.find(
        (t) =>
          t.exitStatus === undefined &&
          (starting(t) === attach || tmuxPids.some((p) => runsIn(t, p))),
      )
    : (asked ??
      held ??
      liveSessionTerminal(all, ws.name, harnessIdOf(ws.path), idle) ??
      // A session whose hook recorded no pid; the cwd needs shell integration.
      (live && !holder
        ? all.find((t) => t.shellIntegration?.cwd?.fsPath === ws.path && !idle(t))
        : undefined));
  if (open) open.show();
  else if (attach) openClaudeTerminal(ws, attach);
  else if (live)
    void vscode.window.showWarningMessage(
      `werkmeister: ${ws.name} already has a session running outside this window's terminals.`,
    );
  else {
    openClaudeTerminal(ws, command);
    return "started";
  }
  if (!session || asked || askedInTmux) return "running";
  // Only what is known: a tab with no recorded session may run *session*, and so may tmux or another window.
  const other = open
    ? Object.entries(records).some(
        ([id, r]) => id !== session && r.pid && runs(r.pid) && runsIn(open, r.pid),
      )
    : holder && holder.id !== session && (!askedPid || askedRuns === false);
  return other ? "other" : "running";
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
  openClaudeTerminal(ws, sessionCommand(ws, mode));
}

const sessionCommand = (ws: { path: string }, mode: Exclude<SessionMode, "resume">) =>
  harnessFor(ws.path).resumeCommand(null, null, undefined, { last: mode === "continue" });
