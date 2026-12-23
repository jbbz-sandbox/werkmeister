/**
 * `werkmeister internal agent-state` — what a workspace's Claude session is doing (SW-46),
 * written by the Claude Code hooks hooks_gen.ts installs and read by
 * `getWorkspaceStatuses()`. The transcript can't carry it: "Claude spoke last"
 * is both a finished run and a question, and a permission prompt writes nothing.
 *
 * Builtins only and fail-open, like pr_guard.ts: PreToolUse runs it on every tool call.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { sandboxHome } from "./config.js";
import { dotDir } from "./dot_dir.js";
import { readEnvFile } from "./env_file.js";
import { WRAP_UP } from "./harness/claude/desktop.js";
import { denyMayStopTurn } from "./harness/hook_output.js";
import { type MetricsEvent, recordEvent, recordStageDone, runTag } from "./metrics.js";
import { findRecordRoot, SHELL_TOOLS } from "./pr_guard.js";
import { childEnv, dockerBin } from "./tool_bins.js";

/**
 * The agent's one word for a workspace: working, needs you (a question or permission prompt), done, or idle.
 *
 * @example
 * ```ts
 * import { type AgentState, getWorkspaceStatuses } from "werkmeister-core/sdk";
 *
 * const { statuses } = await getWorkspaceStatuses();
 * const waiting: AgentState = "needs-you";
 * console.log(statuses.filter((s) => s.workspaceState.agent.id === waiting).map((s) => s.name));
 * ```
 */
export type AgentState = "working" | "needs-you" | "done" | "idle";

// Tools that block on the person even though PreToolUse fired for them.
const ASKS = new Set(["AskUserQuestion", "ExitPlanMode"]);
// idle_prompt repeats a Stop that already happened; auth_success needs nothing.
const BLOCKING_NOTIFICATIONS = new Set(["permission_prompt", "elicitation_dialog"]);

/** What one session is waiting on the person for. `source: "text"` is the reply-text guess. */
export interface SessionAsk {
  kind: "question" | "permission" | "plan";
  what: string;
  at: string;
  source: "session" | "text";
  /** A Desktop wrap_up ask, which outlasts its turn's Stop. */
  via?: "wrap_up";
}

/**
 * One harness session, in its own `<dot-dir>/sessions/<id>.json` (SW-487) so no two sessions
 * share a file: one can't overwrite another's ask, and no lock is needed. `at` is when `status`
 * began (SW-182); `last` is the newest hook event, for telling a crashed session from a quiet one.
 */
export interface SessionRecord {
  status: "busy" | "idle";
  at: string;
  /** Written by a `claude -p` turn, which may only end its own record (SW-397). */
  headless?: true;
  last?: string;
  /** The open tool call; `command` is a Bash command's first 200 characters. */
  tool?: { name: string; command?: string; at: string };
  /** Subagents started and not yet stopped. */
  subagents?: number;
  /** The newest `run_in_background` Bash call, until its exit shows up (SW-570, SW-681); `id` is its task id. */
  shell?: { command: string; at: string; id?: string };
  ask?: SessionAsk;
  /** The last turn reached Stop, so the session is done rather than never started. */
  stopped?: true;
  /** The stopped turn's last paragraph when it asked nothing: an autonomous workspace's guessed ask (SW-1145). */
  reply?: string;
  /** The `claude`/`codex` process the session runs in, found at SessionStart; it holds the workspace while alive (SW-1369). */
  pid?: number;
  /** The session that held the workspace when this one started; this one stays read-only while it lives. */
  held?: string;
}

/** Past this with no hook event, a busy session has crashed or been killed (SW-487 Q7). */
export const SESSION_GONE_MS = 30 * 60_000;

// shortcut: a crash never sends SessionEnd, so a busy record with no hook event for a day is
// dropped as dead; add a heartbeat if a longer silent turn misreads.
export const STALE_SESSION_MS = 24 * 60 * 60_000;

// The id comes from hook input and names a file.
const SESSION_ID = /^[\w-]+$/;
export const sessionsDir = (root: string) => path.join(dotDir(root), "sessions");
const sessionPath = (root: string, id: string) => path.join(sessionsDir(root), `${id}.json`);

function readJson(file: string): Record<string, any> | null {
  try {
    const o = JSON.parse(fs.readFileSync(file, "utf8"));
    return o && typeof o === "object" && !Array.isArray(o) ? o : null;
  } catch {
    return null;
  }
}

function sessionOf(s: any): SessionRecord | null {
  if ((s?.status !== "busy" && s?.status !== "idle") || typeof s.at !== "string") return null;
  const r: SessionRecord = { status: s.status, at: s.at };
  if (s.headless === true) r.headless = true;
  if (typeof s.last === "string") r.last = s.last;
  if (typeof s.tool?.name === "string" && typeof s.tool.at === "string") r.tool = s.tool;
  if (Number.isInteger(s.subagents) && s.subagents > 0) r.subagents = s.subagents;
  if (typeof s.shell?.command === "string" && typeof s.shell.at === "string")
    r.shell = {
      command: s.shell.command,
      at: s.shell.at,
      ...(typeof s.shell.id === "string" && { id: s.shell.id }),
    };
  if (typeof s.ask?.what === "string" && typeof s.ask.at === "string") r.ask = s.ask;
  if (s.stopped === true) r.stopped = true;
  if (typeof s.reply === "string") r.reply = s.reply;
  if (Number.isInteger(s.pid) && s.pid > 1) r.pid = s.pid;
  if (typeof s.held === "string" && SESSION_ID.test(s.held)) r.held = s.held;
  return r;
}

// `<` is false for an unparseable date, so that record counts as stale too.
const freshAt = (now: number) => (r: SessionRecord) =>
  r.status === "idle" || r.ask !== undefined || now - lastOf(r) < STALE_SESSION_MS;

/** Each parseable session record under *root*, with its id and file. */
function sessionFiles(root: string): { id: string; file: string; r: SessionRecord }[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(sessionsDir(root));
  } catch {
    /* no sessions yet */
  }
  return names.flatMap((n) => {
    const id = n.match(/^([\w-]+)\.json$/)?.[1];
    const file = path.join(sessionsDir(root), n);
    const r = id ? sessionOf(readJson(file)) : null;
    return id && r ? [{ id, file, r }] : [];
  });
}

/**
 * The workspace's sessions by id; empty when there are none. A pure read: a busy record with no
 * ask, silent for {@link STALE_SESSION_MS}, is a crashed session and is left out, but its file
 * stays; {@link sweepStaleSessions} deletes it (SW-559, SW-1042). Idle records and asks stay,
 * since a question can wait on the person past a day.
 */
export function readSessions(root: string, now = Date.now()): Record<string, SessionRecord> {
  const fresh = freshAt(now);
  const out: Record<string, SessionRecord> = {};
  for (const { id, r } of sessionFiles(root)) if (fresh(r)) out[id] = r;
  return out;
}

/** Deletes the session files {@link readSessions} leaves out as crashed; the status path runs it. */
export function sweepStaleSessions(root: string, now = Date.now()): void {
  const fresh = freshAt(now);
  for (const { file, r } of sessionFiles(root)) if (!fresh(r)) removeIfStale(file, fresh);
}

// A resume keeps the session id, so re-read: its hook may have just written a fresh record.
// Cleanup only: the record is already left out, so a failed delete must not fail the sweep.
function removeIfStale(file: string, fresh: (r: SessionRecord) => boolean): void {
  try {
    const again = sessionOf(readJson(file));
    if (again && !fresh(again)) fs.rmSync(file, { force: true });
  } catch {
    /* read-only or foreign-owned sessions dir */
  }
}

const HARNESSES = new Set(["claude", "codex"]);

function psLines(args: string[]): string[] {
  return execFileSync("ps", args, { encoding: "utf8", timeout: 2000 }).split("\n");
}

/** The `claude`/`codex` process this hook runs under, or undefined (no `ps`, or a host that runs it under another name). */
export function harnessPid(): number | undefined {
  try {
    const parent = new Map<number, [number, string]>();
    for (const l of psLines(["-axo", "pid=,ppid=,comm="])) {
      const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
      if (m) parent.set(Number(m[1]), [Number(m[2]), path.basename(m[3])]);
    }
    for (let p = process.ppid; p > 1; ) {
      const e = parent.get(p);
      if (!e) return undefined;
      if (HARNESSES.has(e[1])) return p;
      p = e[0];
    }
  } catch {
    /* no ps: the record keeps no pid and never holds the workspace */
  }
  return undefined;
}

/** Whether *pid* still runs a harness: a dead pid, or one reused by another program, holds nothing. */
function harnessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  try {
    return HARNESSES.has(path.basename(psLines(["-o", "comm=", "-p", String(pid)])[0].trim()));
  } catch {
    return false;
  }
}

/** The session holding a workspace: the one a second session there waits behind (SW-1369). */
export interface SessionHolder {
  id: string;
  pid: number;
  ask?: SessionAsk;
}

/**
 * The live session holding *root* other than *self* (and other than *selfPid*'s process, which `/clear` gives a new
 * id): a record whose pid still runs a harness and that isn't itself held behind another. With *clear*, records
 * whose pid has died are deleted, so a crashed session frees the workspace. Records without a pid never hold.
 * A dead session's open question goes with its record: nothing can answer it there any more (SW-1353).
 * shortcut: pids are this host's, so a session in a devcontainer reads as dead from the host and vice versa, and a
 * start on the other side deletes its record; record the host beside the pid if sessions there share a workspace.
 */
export function sessionHolder(
  root: string,
  self: string | null,
  selfPid?: number,
  clear = false,
): SessionHolder | null {
  for (const { id, file, r } of sessionFiles(root)) {
    if (id === self || r.pid === undefined || r.pid === selfPid || r.held) continue;
    if (harnessAlive(r.pid)) return { id, pid: r.pid, ...(r.ask && { ask: r.ask }) };
    if (clear) fs.rmSync(file, { force: true });
  }
  return null;
}

const heldText = (h: SessionHolder) =>
  `Another Claude session (${h.id}, pid ${h.pid}) holds this workspace` +
  (h.ask ? `, waiting on the person: "${h.ask.what}"` : "") +
  ". This session is read-only until that one ends: tell the person, and don't start or continue the run " +
  "here. To take over, the person closes the other session (SW-1369).";

// What a held session may still run: nothing here edits the workspace or starts anything.
const READ_ONLY_TOOLS = new Set([
  "Read",
  "Glob",
  "Grep",
  "LS",
  "NotebookRead",
  "WebFetch",
  "WebSearch",
  "AskUserQuestion",
  "ToolSearch",
  "TodoWrite",
]);

const isHeadless = () => process.env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk") ?? false;

/**
 * The PreToolUse deny for a session started while another held the workspace, or null. Once the holder is gone the
 * session's `held` mark is dropped and it goes on as the holder. Headless turns are never held.
 */
export function heldGate(input: Record<string, any>, root: string): object | null {
  const id = input["session_id"];
  if (input["hook_event_name"] !== "PreToolUse" || isHeadless() || typeof id !== "string")
    return null;
  if (!SESSION_ID.test(id)) return null;
  const file = sessionPath(root, id);
  const own = sessionOf(readJson(file));
  if (!own?.held) return null;
  const holder = sessionHolder(root, id, own.pid);
  if (!holder) {
    delete own.held;
    writeAtomic(file, own);
    return null;
  }
  if (READ_ONLY_TOOLS.has(String(input["tool_name"] ?? ""))) return null;
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: heldText(holder),
    },
  };
}

/**
 * At an interactive SessionStart: this session's harness pid, and the holder it starts behind (null: it holds the
 * workspace itself). Dead holders' records are cleared on the way.
 */
function startClaim(
  input: Record<string, any>,
  root: string,
): { pid?: number; holder: SessionHolder | null } | null {
  const id = input["session_id"];
  if (input["hook_event_name"] !== "SessionStart" || input["agent_id"] || isHeadless()) return null;
  if (typeof id !== "string" || !SESSION_ID.test(id)) return null;
  const pid = harnessPid();
  return { pid, holder: sessionHolder(root, id, pid, true) };
}

const lastOf = (s: SessionRecord) => Date.parse(s.last ?? s.at);
export const sessionGone = (s: SessionRecord, now = Date.now()) =>
  s.status === "busy" && now - lastOf(s) >= SESSION_GONE_MS;

/** The idle limit while a tool call runs, foreground (SW-1037) or a background shell (SW-1047). */
export const STALLED_TOOL_DEFAULT_MS = 90 * 60_000;

/**
 * Whether a background shell still counts as running. A turn that stops after starting it writes nothing more,
 * so it stays a SESSION_GONE_MS past *toolMs* to read stalled before it is taken for a missed exit (SW-1047).
 * The card and {@link agentOf} share it, so preemption and pause read a long test as working too (SW-1058).
 */
export const shellLive = (
  shell: NonNullable<SessionRecord["shell"]>,
  now: number,
  toolMs = STALLED_TOOL_DEFAULT_MS,
) => now - Date.parse(shell.at) < toolMs + SESSION_GONE_MS;

/**
 * The one-word badge older readers show (VS Code, the dashboard, preemption), from the session
 * records alone; null when no session has done anything yet, so the caller falls back to the transcript.
 */
export function agentOf(
  sessions: Record<string, SessionRecord>,
  now = Date.now(),
  toolMs?: number,
): { agent: AgentState; at: string; question: string | null } | null {
  const list = Object.values(sessions);
  const ask = list
    .flatMap((s) => (s.ask ? [s.ask] : []))
    .sort((a, b) => a.at.localeCompare(b.at))[0];
  if (ask) return { agent: "needs-you", at: ask.at, question: ask.what };
  const busy = list.find((s) => s.status === "busy" && !sessionGone(s, now));
  if (busy) return { agent: "working", at: busy.at, question: null };
  // A background shell outlives the turn that started it (SW-681).
  const shell = list.find((s) => s.shell && shellLive(s.shell, now, toolMs))?.shell;
  if (shell) return { agent: "working", at: shell.at, question: null };
  const newest = list.sort((a, b) => lastOf(b) - lastOf(a))[0];
  if (!newest) return null;
  if (newest.stopped) return { agent: "done", at: newest.at, question: null };
  return newest.status === "busy" ? { agent: "idle", at: newest.at, question: null } : null;
}

/**
 * True when the message's last paragraph holds a sentence ending in a question mark, so
 * "Want X? Say so." asks. shortcut: a rhetorical closing `?` still reads as a question; it is
 * shown as a guess, and AskUserQuestion is the reliable signal.
 */
export function asksQuestion(text: string): boolean {
  return /\?(?=[\s*_`'")\]]|$)/.test(questionOf(text));
}

/** The message's last paragraph, which is where its question sits, capped for a card. */
export function questionOf(text: string): string {
  const paragraphs = text.trim().split(/\n\s*\n/);
  return paragraphs[paragraphs.length - 1].trim().slice(0, 200);
}

/**
 * The guessed ask in a reply that asks nothing (SW-1171): the last paragraph holding a `! ` line, a
 * command for the person, which can sit ahead of trailing results; else the last paragraph.
 */
export function replyOf(text: string): string {
  const ask = text
    .trim()
    .split(/\n\s*\n/)
    .filter((p) => /^! /m.test(p))
    .at(-1);
  return ask ? ask.trim().slice(0, 200) : questionOf(text);
}

/** The last *bytes* of a file, as text. */
function tailOf(file: string, bytes: number): string {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/** The newest assistant text in a Claude Code transcript, from its last 64 KiB. */
function lastAssistantText(transcript: string): string | null {
  const lines = tailOf(transcript, 65536).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry: { type?: string; message?: { content?: unknown } };
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue; // the cut-off first line, or a blank
    }
    if (entry.type !== "assistant") continue;
    const content = entry.message?.content;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) continue;
    const texts = content.filter((b) => b?.type === "text" && typeof b.text === "string");
    if (texts.length) return texts.map((b) => b.text).join("\n");
  }
  return null;
}

// shortcut: only the last 1 MiB is searched, so a turn writing more after the exit notice keeps the shell
// until SESSION_GONE_MS; search from the shell's start if that misreads.
const NOTICE_TAIL = 1 << 20;

/**
 * True when the background shell has exited. No hook reports an exit (SW-681): Claude Code writes a
 * `<task-notification>` naming the task id into the transcript, mid-turn or as a turn of its own.
 * A record without an id (written before SW-681, or by Codex) ends at the next turn's Stop, as before.
 */
function shellExited(
  shell: NonNullable<SessionRecord["shell"]>,
  turnFrom: string,
  transcript: unknown,
): boolean {
  if (!shell.id) return shell.at < turnFrom;
  if (typeof transcript !== "string") return false;
  const tag = `<task-id>${shell.id}</task-id>`;
  try {
    return tailOf(transcript, NOTICE_TAIL)
      .split("\n")
      .some((line) => line.includes(tag) && isExitNotice(line, tag));
  } catch {
    return false;
  }
}

/** Only Claude Code's own queue entries: a tool result or a Write quoting the tag is no exit (SW-681). */
function isExitNotice(line: string, tag: string): boolean {
  try {
    const e = JSON.parse(line);
    if (e?.type === "queue-operation") return String(e.content ?? "").includes(tag);
    return (
      e?.attachment?.type === "queued_command" && String(e.attachment.prompt ?? "").includes(tag)
    );
  } catch {
    return false; // the tail's cut-off first line
  }
}

/** A permission prompt for an AskUserQuestion or ExitPlanMode call is that question, not news. */
const askingTool = (s: SessionRecord) =>
  s.ask?.kind !== "permission" && s.tool !== undefined && ASKS.has(s.tool.name);

/**
 * The ask / answer metrics this hook event makes (SW-776): an `ask` only where a tool sets `s.ask`, an
 * `answer` only at the open ask's own tool result, or the next prompt for a wrap_up ask. The paths that
 * merely delete `s.ask` run on every tool call and emit nothing. Also `session.start` / `session.stop` (SW-1172).
 */
export function askEvents(
  input: Record<string, any>,
  current: SessionRecord | null,
  next: SessionRecord | null | undefined,
  now: Date,
  workspace: string,
): MetricsEvent[] {
  const event = input["hook_event_name"];
  const tool = String(input["tool_name"] ?? "");
  const session = String(input["session_id"]);
  // A record already open means a compact or clear restart of a running session, not a new one.
  if (event === "SessionStart" && !current) return [{ event: "session.start", workspace, session }];
  if (event === "SessionEnd" && current && next === null)
    return [{ event: "session.stop", workspace, session }];
  const set = next?.ask;
  if (event === "PreToolUse" && set?.at === now.toISOString() && set.source === "session") {
    if (set.via === "wrap_up") return [{ event: "ask", workspace, session, kind: "wrap-up" }];
    if (ASKS.has(tool) && set.kind !== "permission")
      return [{ event: "ask", workspace, session, kind: set.kind }];
  }
  const open = current?.ask;
  if (open?.source !== "session") return [];
  const answered =
    event === "PostToolUse" || event === "PostToolUseFailure"
      ? !open.via &&
        ((tool === "AskUserQuestion" && open.kind === "question") ||
          (tool === "ExitPlanMode" && open.kind === "plan"))
      : event === "UserPromptSubmit" && open.via === "wrap_up";
  if (!answered) return [];
  const waited = Math.round((now.getTime() - Date.parse(open.at)) / 1000);
  return [
    {
      event: "answer",
      workspace,
      session,
      waited_s: Number.isNaN(waited) ? 0 : Math.max(0, waited),
    },
  ];
}

/**
 * The session's record after this hook event: null removes it, undefined leaves it as it is.
 * *foreign* is a headless turn on an interactive session's id, which counts for busy/idle only.
 */
export function nextSession(
  input: Record<string, any>,
  current: SessionRecord | null,
  now: Date,
  opts: { headless?: boolean; foreign?: boolean } = {},
): SessionRecord | null | undefined {
  const event = input["hook_event_name"];
  const at = now.toISOString();
  const s: SessionRecord = current ? { ...current } : { status: "idle", at };
  if (!opts.foreign) {
    if (opts.headless) s.headless = true;
    else delete s.headless;
  }
  s.last = at;
  const status = (to: SessionRecord["status"]) => {
    if (s.status !== to) Object.assign(s, { status: to, at });
  };
  // Subagent hooks carry the parent's session id plus agent_id (SW-443): never the parent's state.
  if (event === "SubagentStart" || event === "SubagentStop") {
    const n = (s.subagents ?? 0) + (event === "SubagentStart" ? 1 : -1);
    if (n > 0) s.subagents = n;
    else delete s.subagents;
    return s;
  }
  if (input["agent_id"]) return current ? s : undefined;
  const tool = String(input["tool_name"] ?? "");
  const turnOnly = opts.foreign; // its prompt and tools belong to the fork, not the open session
  switch (event) {
    case "SessionStart":
      status("idle");
      // A new or resumed session has no subagents yet; a missed SubagentStop must not stick.
      if (!turnOnly)
        for (const k of ["tool", "ask", "stopped", "reply", "subagents", "shell"] as const)
          delete s[k];
      return s;
    case "UserPromptSubmit":
      status("busy");
      if (!turnOnly) for (const k of ["tool", "ask", "stopped", "reply"] as const) delete s[k];
      return s;
    case "PreToolUse": {
      status("busy");
      if (turnOnly) return s;
      delete s.stopped;
      delete s.reply;
      const command = input["tool_input"]?.["command"];
      s.tool = {
        name: tool,
        ...(typeof command === "string" && { command: command.slice(0, 200) }),
        at,
      };
      // shortcut: only the newest background shell is kept, so an older one still running after a newer
      // one exits reads as done; keep a list keyed by task id if that misreads.
      if (tool === "Bash" && input["tool_input"]?.["run_in_background"] === true)
        s.shell = { command: typeof command === "string" ? command.slice(0, 200) : "", at };
      const wrapAsk = input["tool_input"]?.["ask"];
      if (tool === WRAP_UP && typeof wrapAsk === "string" && wrapAsk.trim())
        s.ask = { kind: "question", what: wrapAsk.trim(), at, source: "session", via: "wrap_up" };
      else if (tool === "AskUserQuestion") {
        const q = input["tool_input"]?.["questions"]?.[0]?.["question"];
        s.ask = {
          kind: "question",
          what: typeof q === "string" ? q : "Answer the question",
          at,
          source: "session",
        };
      } else if (tool === "ExitPlanMode")
        s.ask = { kind: "plan", what: "Approve the plan?", at, source: "session" };
      else delete s.ask;
      return s;
    }
    case "PostToolUse":
    case "PostToolUseFailure": {
      status("busy");
      if (turnOnly) return s;
      delete s.tool;
      // Claude Code names the task in its result; its exit notice and a TaskStop name the same id (SW-681).
      const taskId = input["tool_response"]?.["backgroundTaskId"];
      if (
        s.shell &&
        typeof taskId === "string" &&
        input["tool_input"]?.["run_in_background"] === true
      )
        s.shell = { ...s.shell, id: taskId };
      const stopped = input["tool_input"]?.["task_id"] ?? input["tool_input"]?.["shell_id"];
      if ((tool === "TaskStop" || tool === "KillShell") && s.shell?.id && stopped === s.shell.id)
        delete s.shell;
      // wrap_up returns at once; its ask still waits on the person.
      if (!(tool === WRAP_UP && s.ask?.via === "wrap_up")) delete s.ask;
      return s;
    }
    case "Notification": {
      const type = input["notification_type"];
      const message = String(input["message"] ?? "");
      // Claude Code before notification_type sent only the message.
      const blocks =
        typeof type === "string"
          ? BLOCKING_NOTIFICATIONS.has(type)
          : !/waiting for your input/i.test(message);
      if (!blocks || turnOnly || askingTool(s) || s.ask?.kind === "permission") return undefined;
      s.ask = {
        kind: type === "elicitation_dialog" ? "question" : "permission",
        what: message || "Approve the tool call?",
        at,
        source: "session",
      };
      return s;
    }
    case "PermissionRequest": {
      // Claude Code's and Codex's approval prompt; Notification may also fire for it (deduped here).
      if (turnOnly || askingTool(s) || s.ask?.kind === "permission") return undefined;
      const described = input["tool_input"]?.["description"];
      s.ask = {
        kind: "permission",
        what:
          typeof described === "string" && described.trim()
            ? described.trim()
            : `Approve ${tool || "the tool call"}?`,
        at,
        source: "session",
      };
      return s;
    }
    case "PermissionDenied":
      if (s.ask?.kind === "permission") delete s.ask;
      return s;
    case "Stop":
    // Grok's docs say an interrupt fires StopCancelled; a headless 1.0.116 run sent Stop (SW-1533).
    case "StopCancelled":
    case "StopFailure": {
      // `at` before the flip: this turn's start, or the previous Stop when no hook marked it busy.
      const turnFrom = s.at;
      status("idle");
      if (turnOnly) return s;
      delete s.tool;
      if (s.shell && shellExited(s.shell, turnFrom, input["transcript_path"])) delete s.shell;
      s.stopped = true;
      let text: string | null = null;
      if (typeof input["last_assistant_message"] === "string")
        text = input["last_assistant_message"];
      else if (typeof input["transcript_path"] === "string")
        text = lastAssistantText(input["transcript_path"]);
      // An open wrap_up ask is the real question; the reply text only restates it (SW-1005).
      delete s.reply;
      if (s.ask?.via !== "wrap_up" && text && asksQuestion(text))
        s.ask = { kind: "question", what: questionOf(text), at, source: "text" };
      else if (s.ask?.via !== "wrap_up") {
        delete s.ask;
        if (text?.trim()) s.reply = replyOf(text);
      }
      return s;
    }
    case "SessionEnd":
      return opts.foreign ? s : null;
    default:
      return undefined;
  }
}

/** `<dot-dir>/paused.json` (SW-70). Its existence is the marker {@link pauseGate} checks. */
export interface PausedFile {
  at: string;
  /** The containers that were running at pause time, in dependency order. */
  containers: string[];
  /** The agent was mid-turn, so Resume tells the session to continue. */
  was_working: boolean;
}

export const PAUSED_REASON =
  "Workspace paused by the person from its card. End your turn now; it continues when they press Resume.";
export const RESUME_NUDGE = "Workspace resumed by the person. Continue where you left off.";

export const pausedPath = (root: string) => path.join(dotDir(root), "paused.json");
export const nudgePath = (root: string) => path.join(dotDir(root), "resume-nudge.json");
/** `<dot-dir>/waiting.json` (SW-181): the feature is queued for capacity; {@link pauseGate} holds the session. */
export const waitingPath = (root: string) => path.join(dotDir(root), "waiting.json");

// Rename so a reader (the status sweep, the hook) never sees half a file.
export function writeAtomic(file: string, body: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(body)}\n`);
  fs.renameSync(tmp, file);
}

/** The pause record, or null when there is none or it doesn't parse. */
export function readPaused(root: string): PausedFile | null {
  try {
    const o = JSON.parse(fs.readFileSync(pausedPath(root), "utf8"));
    if (typeof o?.at !== "string" || !Array.isArray(o.containers)) return null;
    return { at: o.at, containers: o.containers.map(String), was_working: o.was_working === true };
  } catch {
    return null;
  }
}

export function writePaused(root: string, p: PausedFile): void {
  writeAtomic(pausedPath(root), p);
}

export function clearPaused(root: string): void {
  fs.rmSync(pausedPath(root), { force: true });
}

export interface WaitingFile {
  position: number;
  reason: string;
  /** A service start blocked on capacity (SW-540): its own poll admits it, not the grant. */
  services?: string[];
  /** Released its own containers to wait for the whole set: keeps its gate place (SW-675). */
  gate?: true;
  /** ISO time of the first wait, kept across re-polls: the queue's starvation bound reads it (SW-675). */
  since?: string;
  /** The `--service` start whose poll gave up but kept its place: the grant starts *service* (SW-701). */
  parked?: { service: string };
}

/**
 * The waiting record, or null when there is none or it doesn't parse. Its `position` is the one
 * `budget status` shows, read from the queue now: the stored number is a snapshot nothing rewrites
 * for a preempted waiter (SW-988).
 */
export function readWaiting(root: string): WaitingFile | null {
  const w = storedWaiting(root);
  const position = w && queuePosition(root);
  return position ? { ...w, position } : w;
}

// scheduler_state's leasesPath; not imported, for the same reason as queuePath below.
const leasesPath = () => path.join(sandboxHome(), "scheduler", "leases.json");

/** *root*'s place in queue.json, gate waiters first as `queueOrder` has it; null when not queued. */
function queuePosition(root: string): number | null {
  const feature = featureOf(root);
  let queue: unknown;
  try {
    queue = JSON.parse(fs.readFileSync(queuePath(), "utf8"));
  } catch {
    return null;
  }
  if (!feature || !Array.isArray(queue) || !queue.includes(feature)) return null;
  let leases: Record<string, { workspace?: unknown }> = {};
  try {
    leases = JSON.parse(fs.readFileSync(leasesPath(), "utf8")) ?? {};
  } catch {
    // no leases: no gate waiters to put first
  }
  // shortcut: budget status also puts first a service start beside its feature's running containers,
  // which needs Docker; this reads the gate flag only. Read Docker here if a gate's number shows wrong.
  const gate = (f: string) => {
    const ws = f === feature ? root : leases[f]?.workspace;
    return typeof ws === "string" && ws !== "" && storedWaiting(ws)?.gate === true;
  };
  const names = queue.map(String);
  const order = [...names.filter(gate), ...names.filter((f) => !gate(f))];
  return order.indexOf(feature) + 1;
}

function storedWaiting(root: string): WaitingFile | null {
  try {
    const o = JSON.parse(fs.readFileSync(waitingPath(root), "utf8"));
    if (!Number.isInteger(o?.position)) return null;
    return {
      position: o.position,
      reason: String(o.reason ?? ""),
      ...(Array.isArray(o.services) ? { services: o.services.map(String) } : {}),
      ...(o.gate === true ? { gate: true as const } : {}),
      ...(typeof o.since === "string" ? { since: o.since } : {}),
      ...(typeof o.parked?.service === "string" ? { parked: { service: o.parked.service } } : {}),
    };
  } catch {
    return null;
  }
}

/** {@link readWaiting}, without a service-start wait whose poll has died. */
export function liveWaiting(root: string): WaitingFile | null {
  const waiting = readWaiting(root);
  // The poll rewrites the file every 15 s; a killed one leaves it behind (no finally on SIGTERM), and the
  // scheduler drops such a waiter after 60 s, so an older file is a dead wait, not a live one.
  const at = fs.statSync(waitingPath(root), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  // A parked start has no poll by design (SW-701).
  return waiting?.services && !waiting.parked && Date.now() - at > 60_000 ? null : waiting;
}

export function writeWaiting(root: string, w: WaitingFile): void {
  writeAtomic(waitingPath(root), w);
}

export function clearWaiting(root: string): void {
  fs.rmSync(waitingPath(root), { force: true });
}

/** Why werkmeister last stopped this workspace on its own (SW-702): preemption or the idle reaper. */
export interface LastStop {
  at: string;
  why: string;
  killed: string[];
}

const lastStopPath = (root: string) => path.join(dotDir(root), "last-stop.json");

export function writeLastStop(root: string, stop: LastStop): void {
  writeAtomic(lastStopPath(root), stop);
}

/** Read and remove the last stop, so one grant reports it once. */
export function claimLastStop(root: string): LastStop | null {
  const last = readLastStop(root);
  fs.rmSync(lastStopPath(root), { force: true });
  return last;
}

/** The last stop, left in place for the grant that reports it (SW-998). */
export function readLastStop(root: string): LastStop | null {
  try {
    const o = JSON.parse(fs.readFileSync(lastStopPath(root), "utf8"));
    if (typeof o?.why !== "string") return null;
    return {
      at: String(o.at),
      why: o.why,
      killed: Array.isArray(o.killed) ? o.killed.map(String) : [],
    };
  } catch {
    return null;
  }
}

/** The pending "continue" for a live session, left by Resume for the pane to deliver. */
export function readNudge(root: string): string | null {
  try {
    const o = JSON.parse(fs.readFileSync(nudgePath(root), "utf8"));
    return typeof o?.message === "string" ? o.message : null;
  } catch {
    return null;
  }
}

export function writeNudge(root: string, message: string, now = new Date()): void {
  writeAtomic(nudgePath(root), { message, at: now.toISOString() });
}

/** Read and remove the pending nudge, so only one deliverer sends it. */
export function claimNudge(root: string): string | null {
  const message = readNudge(root);
  fs.rmSync(nudgePath(root), { force: true });
  return message;
}

/** A system notice for the card, apart from any session's ask (SW-487): only its resolver or the person clears it. */
export interface Notice {
  what: string;
  action: string;
  at: string;
  url?: string;
}

const noticesPath = (root: string) => path.join(dotDir(root), "notices.json");

export function readNotices(root: string): Record<string, Notice> {
  const out: Record<string, Notice> = {};
  for (const [id, n] of Object.entries(readJson(noticesPath(root)) ?? {}) as [string, any][])
    if (typeof n?.what === "string" && typeof n.at === "string")
      out[id] = {
        what: n.what,
        action: String(n.action ?? ""),
        at: n.at,
        ...(n.url && { url: String(n.url) }),
      };
  return out;
}

// shortcut: read-modify-write; pr watch writes under its lock, but a dismiss from the pane can race it. Lock if a notice is lost.
export function raiseNotice(
  root: string,
  id: string,
  n: Omit<Notice, "at">,
  now = new Date(),
): void {
  const all = readNotices(root);
  if (all[id]?.what === n.what) return;
  writeAtomic(noticesPath(root), { ...all, [id]: { ...n, at: now.toISOString() } });
}

/**
 * Removes one notice from a workspace's notices (the alerts werkmeister raises for a person,
 * such as a PR auto-fix that needs attention). Runs in-process: it rewrites the workspace's
 * notices file. A missing id does nothing.
 *
 * @param root - The workspace folder's absolute path.
 * @param id - The notice's id.
 *
 * @example
 * ```ts
 * import { clearNotice, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const root = await resolveWorkspaceDir("my-workspace");
 * clearNotice(root, "autofix-werkmeister");
 * ```
 */
export function clearNotice(root: string, id: string): void {
  const all = readNotices(root);
  if (!(id in all)) return;
  delete all[id];
  writeAtomic(noticesPath(root), all);
}

/** `<dot-dir>/wake-nudge-<session>.json` (SW-418): a `pr watch` wake held for that open session. */
export const wakeNudgePath = (root: string, session: string) =>
  path.join(dotDir(root), `wake-nudge-${session}.json`);
function readWakeNudge(file: string): string | null {
  try {
    const message = JSON.parse(fs.readFileSync(file, "utf8"))?.message;
    return typeof message === "string" ? message : null;
  } catch {
    return null;
  }
}

const pendingWake = (root: string, session: unknown) =>
  typeof session === "string" &&
  SESSION_ID.test(session) &&
  fs.existsSync(wakeNudgePath(root, session));

/**
 * Each session with a held wake in *root* and when its file last changed, for the band to prompt when
 * idle (SW-463); `at` tells a new wake from one already prompted for.
 */
export function heldWakes(root: string): { session: string; at: string }[] {
  let names: string[];
  try {
    names = fs.readdirSync(dotDir(root));
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    const session = n.match(/^wake-nudge-(.+)\.json$/)?.[1];
    if (!session || !SESSION_ID.test(session)) return [];
    try {
      return [{ session, at: fs.statSync(wakeNudgePath(root, session)).mtime.toISOString() }];
    } catch {
      return []; // claimed since the listing
    }
  });
}

/** Queue *message* for *session*'s next hook event, after any it hasn't had yet. */
export function writeWakeNudge(root: string, session: string, message: string, now = new Date()) {
  if (!SESSION_ID.test(session)) return;
  const file = wakeNudgePath(root, session);
  // Claimed like deliverWake does (SW-475): a hook firing meanwhile finds no file, so it can't
  // deliver what this write puts back. Writers are serialized by the pr-watch lock.
  const claimed = `${file}.${process.pid}-${now.getTime()}.claimed`;
  let before: string | null = null;
  try {
    fs.renameSync(file, claimed);
    before = readWakeNudge(claimed);
  } catch {
    /* nothing held */
  }
  try {
    writeAtomic(file, {
      message: before ? `${before}\n\n${message}` : message,
      at: now.toISOString(),
    });
  } catch (e) {
    // Put the held wake back (SW-502) so pendingWake and deliverWake still find it.
    if (before !== null) fs.renameSync(claimed, file);
    throw e;
  }
  fs.rmSync(claimed, { force: true });
}

/**
 * The hook's stdout handing *input*'s session its pending wake, or null. Claimed by renaming
 * the file first (SW-444): a rename succeeds once, so parallel hooks deliver it once, and a
 * `pr watch` write after it starts a new file instead of being dropped. Stop is blocked so a
 * turn that is ending still reads it.
 */
export function deliverWake(input: Record<string, any>, root: string): object | null {
  const event = input["hook_event_name"];
  if (event !== "UserPromptSubmit" && event !== "PostToolUse" && event !== "Stop") return null;
  // A subagent's hooks carry the parent's session id plus agent_id (seen live, Claude Code 2.1.318,
  // SW-443); its context isn't the conversation's.
  if (input["agent_id"]) return null;
  if (!pendingWake(root, input["session_id"])) return null;
  const file = wakeNudgePath(root, input["session_id"]);
  const claimed = `${file}.${process.pid}-${Date.now()}.claimed`;
  try {
    fs.renameSync(file, claimed);
  } catch {
    return null; // another hook claimed it
  }
  const message = readWakeNudge(claimed);
  fs.rmSync(claimed, { force: true });
  if (message === null) return null;
  return event === "Stop"
    ? { decision: "block", reason: message }
    : { hookSpecificOutput: { hookEventName: event, additionalContext: message } };
}

/**
 * A whole-feature waiting.json whose feature the queue no longer holds: a start or grant that dropped it
 * without clearing the file, which held the session with a stale position (SW-713). Five seconds old at
 * least, since admission writes this file before the queue (SW-246). Unsure (no FEATURE): not left over.
 */
// scheduler_state's queuePath; not imported, since that module loads Docker and this hook runs on every tool call.
const queuePath = () => path.join(sandboxHome(), "scheduler", "queue.json");

/** The workspace's FEATURE from its `.env`, or undefined. */
function featureOf(root: string): string | undefined {
  try {
    return readEnvFile(path.join(root, ".env"))["FEATURE"] || undefined;
  } catch {
    return undefined;
  }
}

export function leftOver(root: string): boolean {
  const at = fs.statSync(waitingPath(root), { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
  if (Date.now() - at < 5_000) return false;
  const feature = featureOf(root);
  if (!feature) return false;
  try {
    const queue: unknown = JSON.parse(fs.readFileSync(queuePath(), "utf8"));
    return !(Array.isArray(queue) && queue.includes(feature));
  } catch {
    return true; // no queue file: nothing waits
  }
}

/**
 * Whether Docker shows a running container of *feature*: then its queue entry is stale, since a whole `up`
 * of a running feature never queues (SW-909). Asked only before holding a command; unreadable is false (SW-986).
 */
function featureRuns(feature: string): boolean {
  try {
    const out = execFileSync(
      dockerBin(),
      [
        "ps",
        "-q",
        "--filter",
        `label=com.werkmeister.feature=${feature}`,
        "--filter",
        "status=running",
      ],
      { encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "ignore"], env: childEnv() },
    );
    return out.trim() !== "";
  } catch {
    return false;
  }
}

// Programs that start containers or run tests. A list of what is held, not of what passes: the ticket names
// the held set, and an allowlist would hold `werkmeister feature stop`, the command that frees room (SW-768).
// Not `feature up`: queued, it only re-asks admission, and holding it kept a session from starting (SW-992).
const HELD_PROGRAMS = new Set([
  "docker",
  "pnpm",
  "npm",
  "npx",
  "node",
  "turbo",
  "vitest",
  "with-temp-home",
  "with-fixture-workspace",
]);
const HELD_WERKMEISTER = /^(feature restart|pr (gate|open))(\s|$)/;
// The MCP forms of the held commands (SW-832); `workspace-pr` `status` passes like `pr status`.
const NEEDS_CAPACITY_TOOL = /^mcp__.*werkmeister.*__(restart|test|workspace-pr)$/;
const SHELL_KEYWORDS = new Set([
  "{",
  "}",
  "!",
  "if",
  "then",
  "do",
  "else",
  "elif",
  "while",
  "until",
]);
// Run the word after them (and their `-x`/numeric arguments) as the program.
const WRAPPERS = new Set([
  "env",
  "time",
  "command",
  "exec",
  "nohup",
  "sudo",
  "nice",
  "timeout",
  "xargs",
]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
// Options whose following words are a command the program runs.
const EXEC_OPTIONS = new Map([
  ["find", /^-(exec|execdir|ok|okdir)$/],
  ["git", /^(-x|--exec)$/],
]);

/** Index of the program among a simple command's words, past assignments, keywords and wrappers; -1 for none. */
function programAt(words: string[]): number {
  let k = 0;
  while (k < words.length) {
    if (SHELL_KEYWORDS.has(words[k]) || /^[A-Za-z_]\w*=/.test(words[k])) k++;
    else if (WRAPPERS.has(words[k])) {
      k++;
      // `xargs -I {}`, `timeout -s KILL`, `env -u CI`, `sudo -u root`: the option's value is no program.
      while (k < words.length && /^[-\d]/.test(words[k]))
        k += /^-[IusknLPd]$/.test(words[k]) ? 2 : 1;
    } else return k;
  }
  return -1;
}

/**
 * The simple commands a shell line runs, each as its words with quotes removed: one per `&& || ; | &` or
 * newline segment, and per `$(…)`, backtick, `( … )` and heredoc fed to a shell. Quoted text, other heredoc
 * bodies, comments and redirect targets are data, so a commit message or printf naming node runs nothing (SW-1065).
 * shortcut: no `case` patterns, aliases, functions, shells fed on stdin (`… | sh`, `bash <<< …`) or substitutions in
 * an unquoted heredoc's body; a misread command passes, as a held list allows (SW-768). Widen it if agents use those.
 */
function simpleCommands(s: string): string[][] {
  const out: string[][] = [];
  scan(s, 0, "", out);
  return out;
}

/** Scans *s* from *from* to *stop* (or the end) into *out*; returns the index past *stop*. */
function scan(s: string, from: number, stop: string, out: string[][]): number {
  let words: string[] = [];
  let word: string | null = null;
  let redirectTarget = false;
  const heredocs: { delim: string; tabs: boolean; code: boolean }[] = [];
  const endWord = () => {
    if (word === null) return;
    if (redirectTarget) redirectTarget = false;
    else words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) out.push(words);
    words = [];
    redirectTarget = false;
  };
  let i = from;
  while (i < s.length) {
    const c = s[i];
    if (stop && c === stop) {
      endCommand();
      return i + 1;
    }
    if (c === "\\") {
      if (s[i + 1] !== "\n") word = (word ?? "") + (s[i + 1] ?? "");
      i += 2;
    } else if (c === "'") {
      const end = s.indexOf("'", i + 1) < 0 ? s.length : s.indexOf("'", i + 1);
      word = (word ?? "") + s.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      // Only a substitution inside double quotes runs.
      let w: string = word ?? "";
      for (i++; i < s.length && s[i] !== '"'; ) {
        if (s[i] === "\\") (w += s[i + 1] ?? ""), (i += 2);
        else if (s.startsWith("$(", i)) i = scan(s, i + 2, ")", out);
        else if (s[i] === "`") i = scan(s, i + 1, "`", out);
        else w += s[i++];
      }
      word = w;
      i++;
    } else if (s.startsWith("$(", i)) {
      word ??= "";
      i = scan(s, i + 2, ")", out);
    } else if (c === "`") {
      word ??= "";
      i = scan(s, i + 1, "`", out);
    } else if (c === "#" && word === null) {
      while (i < s.length && s[i] !== "\n") i++;
    } else if (s.startsWith("<<", i) && !s.startsWith("<<<", i)) {
      endWord();
      i += 2;
      const tabs = s[i] === "-";
      if (tabs) i++;
      while (s[i] === " " || s[i] === "\t") i++;
      const m = /^(['"]?)([^\s;&|<>()'"]+)\1/.exec(s.slice(i));
      if (m) {
        const k = programAt(words);
        const code = k >= 0 && SHELLS.has(path.posix.basename(words[k])) && !words.includes("-c");
        heredocs.push({ delim: m[2], tabs, code });
        i += m[0].length;
      }
    } else if (c === "<" || c === ">" || (c === "&" && s[i + 1] === ">")) {
      if (word !== null && /^\d+$/.test(word)) word = null; // the fd of `2>&1`
      endWord();
      for (i++; s[i] === ">" || s[i] === "<" || s[i] === "&" || s[i] === "|"; ) i++;
      redirectTarget = true;
    } else if (c === "(") {
      endCommand();
      i = scan(s, i + 1, ")", out);
    } else if (c === "\n") {
      endCommand();
      i++;
      for (const h of heredocs.splice(0)) {
        const body: string[] = [];
        while (i < s.length) {
          const nl = s.indexOf("\n", i) < 0 ? s.length : s.indexOf("\n", i);
          const line = s.slice(i, nl);
          i = nl + 1;
          if ((h.tabs ? line.replace(/^\t+/, "") : line) === h.delim) break;
          body.push(line);
        }
        if (h.code) scan(body.join("\n"), 0, "", out);
      }
    } else if (c === ";" || c === "&" || c === "|" || c === ")") {
      endCommand();
      i++;
    } else if (c === " " || c === "\t") {
      endWord();
      i++;
    } else {
      word = (word ?? "") + c;
      i++;
    }
  }
  endCommand();
  return i;
}

/** Whether a Bash command line runs a held program, through `sh -c` and `eval` scripts too. */
function runsHeld(line: string, depth = 0): boolean {
  return simpleCommands(line).some((words) => {
    const k = programAt(words);
    if (k < 0) return false;
    const name = path.posix.basename(words[k]);
    const args = words.slice(k + 1);
    // `docker ps` reads, starts nothing: the deny text tells a held agent to run it (SW-909 review).
    if (HELD_PROGRAMS.has(name)) return !(name === "docker" && args[0] === "ps");
    if (name === "werkmeister" || name === "w9r") return HELD_WERKMEISTER.test(args.join(" "));
    if (depth > 4) return false;
    if (name === "eval") return runsHeld(args.join(" "), depth + 1);
    const x = args.findIndex((a) => EXEC_OPTIONS.get(name)?.test(a));
    if (x >= 0 && runsHeld(args.slice(x + 1).join(" "), depth + 1)) return true;
    const c = SHELLS.has(name) ? args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a)) : -1;
    return c >= 0 && runsHeld(args[c + 1] ?? "", depth + 1);
  });
}

function needsCapacity(input: Record<string, any>): boolean {
  if (input["hook_event_name"] !== "PreToolUse") return false;
  const tool = String(input["tool_name"] ?? "");
  if (SHELL_TOOLS.has(tool)) return runsHeld(String(input["tool_input"]?.["command"] ?? ""));
  return NEEDS_CAPACITY_TOOL.test(tool) && input["tool_input"]?.["action"] !== "status";
}

/**
 * The hook's stdout while the workspace is paused or waiting for capacity, or null. `continue: false` ends
 * the turn with the transcript intact; the deny also holds where a host ignores it.
 */
export function pauseGate(input: Record<string, any>, root: string): object | null {
  // Paused wins: Resume, not a grant, is what the person is waiting to press.
  const paused = fs.existsSync(pausedPath(root));
  const waiting = paused ? null : readWaiting(root);
  if (!paused && !waiting) return null;
  // A service start's wait (SW-540) is this session's own job: the person must be able to prompt it
  // and it must be able to run the tool that stops the wait (SW-545). Only a whole-feature queue holds it.
  if (waiting?.services) return null;
  if (waiting && leftOver(root)) {
    clearWaiting(root);
    return null;
  }
  // Queued, only what needs this workspace's containers or the CPUs waits: the record, git and
  // `feature stop` (which frees room) go on, and so do prompts (SW-768).
  if (waiting && !needsCapacity(input)) return null;
  const feature = featureOf(root);
  // Its containers run: the entry is stale and no grant will come, so it holds nothing (SW-986).
  if (waiting && feature && featureRuns(feature)) {
    clearWaiting(root);
    return null;
  }
  // An agent read the older text as "not admitted" and stopped over running containers (SW-909).
  const reason = waiting
    ? `Waiting for capacity (position ${waiting.position}): this workspace is queued, so containers and ` +
      "tests wait until it starts. Not a failure: `docker ps --filter " +
      `label=com.werkmeister.feature=${feature ?? "<feature>"}\` showed none of its containers running (or ` +
      "could not be read). Check it yourself, without asking a person: run `werkmeister budget status`. If it " +
      "lists this workspace under Running, this queue entry is stale: rerun the command, which goes through. " +
      "If it lists it under Waiting, go on with edits and git and rerun the command once it starts; or end the " +
      "turn, and a grant notice tells this session to continue."
    : // SW-1169: a session reopened from before Resume read this as current and stopped without trying.
      `${PAUSED_REASON} (read ${pausedPath(root)}; the pause ends when it is gone. After Resume or a ` +
      "message from the person, retry one command before saying it is paused.)";
  switch (input["hook_event_name"]) {
    case "PreToolUse": {
      const deny = {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      };
      // Queued, the turn goes on (SW-992): ending it left the session idle on a grant notice that can be lost.
      if (waiting || !denyMayStopTurn(process.env.WERKMEISTER_HOOK_HARNESS)) return deny;
      return { continue: false, stopReason: reason, ...deny };
    }
    case "UserPromptSubmit":
      // One guard for every sender: the person, claude-send, PR callbacks, check-in.
      return {
        decision: "block",
        reason: "This workspace is paused. Press ▶ Resume on its card first.",
      };
    default:
      return null;
  }
}

/**
 * Context for a UserPromptSubmit while this session's own service start waits for capacity (SW-540), else
 * null. Not a gate (SW-545): the prompt goes on to be recorded, so the session still reads as working.
 */
export function serviceWaitContext(input: Record<string, any>, root: string): string | null {
  if (input["hook_event_name"] !== "UserPromptSubmit") return null;
  const waiting = liveWaiting(root);
  if (!waiting?.services) return null;
  if (waiting.parked && leftOver(root)) {
    clearWaiting(root); // its queue entry is gone (`feature down`, a dropped waiter): nothing will start it
    return null;
  }
  if (waiting.parked)
    return (
      `This workspace's start of ${waiting.parked.service} is queued for capacity (position ${waiting.position}). ` +
      "Nothing polls for it: it starts by itself when room frees, and the session is told to continue. " +
      "Rerunning `werkmeister feature up --service` keeps its place."
    );
  return (
    `This session's own service start is waiting for capacity (position ${waiting.position}): ` +
    `${waiting.services.join(", ")}. The werkmeister command that started it (pr gate, pr open or ` +
    "feature up --service), usually a background job in this session, polls every 15 s for up to " +
    "10 min and goes on by itself when room frees. To stop the wait, stop that job (TaskStop, or kill " +
    "its pid; never pkill)."
  );
}

/**
 * A grant's (or Resume's) "continue" the session never got as a prompt, as context for its next prompt or for
 * the answer to its question (SW-1246): a grant 21 s into an open question waited 5.5 h behind the running turn,
 * and the next prompt deleted it as stale. Claimed by rename, as {@link deliverWake}, so the band can't send it too.
 */
export function deliverResumeNudge(input: Record<string, any>, root: string): string | null {
  const event = input["hook_event_name"];
  const answered = event === "PostToolUse" && input["tool_name"] === "AskUserQuestion";
  if ((event !== "UserPromptSubmit" && !answered) || input["agent_id"]) return null;
  const file = nudgePath(root);
  const claimed = `${file}.${process.pid}-${Date.now()}.claimed`;
  try {
    fs.renameSync(file, claimed);
  } catch {
    return null; // none, or another hook or the band claimed it
  }
  try {
    const o = JSON.parse(fs.readFileSync(claimed, "utf8"));
    return typeof o?.message === "string" ? o.message : null;
  } catch {
    return null;
  } finally {
    fs.rmSync(claimed, { force: true });
  }
}

/** *wake*'s output for *event* with *context* in front: the hook prints one JSON object. */
function withContext(wake: object | null, context: string, event = "UserPromptSubmit"): object {
  const prior = (wake as { hookSpecificOutput?: { additionalContext?: string } } | null)
    ?.hookSpecificOutput?.additionalContext;
  const additionalContext = prior ? `${context}\n\n${prior}` : context;
  return { hookSpecificOutput: { hookEventName: event, additionalContext } };
}

/** Apply one hook event to its session's record in the workspace holding its cwd. Returns the file written, or null. */
export function record(
  input: Record<string, any>,
  now = new Date(),
  claim: ReturnType<typeof startClaim> = null,
): string | null {
  const root = findRecordRoot(String(input["cwd"] || process.cwd()));
  const id = input["session_id"];
  if (!root || typeof id !== "string" || !SESSION_ID.test(id)) return null;
  const file = sessionPath(root, id);
  const current = sessionOf(readJson(file));
  const headless = isHeadless();
  // `claude -p --resume <id>` shares an open session's id: its busy/idle counts, its end must not end that session.
  const foreign = headless && current !== null && !current.headless;
  const next = nextSession(input, current, now, { headless, foreign });
  if (claim && next) {
    if (claim.pid) next.pid = claim.pid;
    else delete next.pid;
    if (claim.holder) next.held = claim.holder.id;
    else delete next.held;
  }
  if (!foreign)
    for (const e of askEvents(input, current, next, now, path.basename(root)))
      recordEvent({ ...e, ...runTag(root) }, now.toISOString());
  if (next === undefined) return null;
  if (next === null) {
    if (!current) return null;
    fs.rmSync(file, { force: true });
    return file;
  }
  // shortcut: parallel tool calls in one session still race on its own file (the last `tool` wins);
  // both are busy and none carries an ask, which only blocking tools and prompts set.
  fs.mkdirSync(sessionsDir(root), { recursive: true });
  writeAtomic(file, next);
  return file;
}

/**
 * Hook entrypoint: reads the event from stdin and always exits 0. Prints only the
 * pause gate; a blocked event records nothing, so it can't read as `working`.
 */
export function main(): void {
  try {
    const raw = process.stdin.isTTY ? "" : fs.readFileSync(0, "utf8");
    const parsed = raw.trim() ? JSON.parse(raw) : {};
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
    const root = findRecordRoot(String(parsed["cwd"] || process.cwd()));
    const gate = root ? (pauseGate(parsed, root) ?? heldGate(parsed, root)) : null;
    if (gate) {
      console.log(JSON.stringify(gate));
      return;
    }
    const claim = root ? startClaim(parsed, root) : null;
    const nudge = root ? deliverResumeNudge(parsed, root) : null;
    const wake = root ? deliverWake(parsed, root) : null;
    const wait = [
      claim?.holder && heldText(claim.holder),
      nudge,
      root && serviceWaitContext(parsed, root),
    ]
      .filter(Boolean)
      .join("\n\n");
    if (wait) console.log(JSON.stringify(withContext(wake, wait, parsed["hook_event_name"])));
    else if (wake) console.log(JSON.stringify(wake));
    // A blocked Stop isn't the end of the turn, so it records nothing, like the pause gate.
    if (wake && parsed["hook_event_name"] === "Stop") return;
    record(parsed, new Date(), claim);
    // The agent commits stage output itself, so the next tool call is the first werkmeister sees of it (SW-777).
    if (root && parsed["hook_event_name"] === "PostToolUse" && !parsed["agent_id"])
      recordStageDone(root);
  } catch {
    // a hook must never break the session
  }
}
