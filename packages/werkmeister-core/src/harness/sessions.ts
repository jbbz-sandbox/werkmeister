/**
 * Session-file helpers every adapter shares (SW-384): the transcript window, the
 * file tail and the workspace list's agent signal. An adapter supplies only how
 * its session lines parse.
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  type AgentState,
  agentOf,
  asksQuestion,
  questionOf,
  readSessions,
} from "../agent_state.js";
import { sandboxHome } from "../config.js";
import { runCapture } from "../tool_bins.js";
import { turnStatus } from "./turn.js";
import type { SessionMessage, SessionSignal } from "./types.js";

/** Whether *dir* holds a PR-reconcile session: no workspace, no hooks, and third-party PR text in the chat. */
export const isReconcileDir = (dir: string): boolean =>
  path.resolve(dir).startsWith(path.resolve(sandboxHome(), "reconcile") + path.sep);

/** Past this, a turn whose transcript ends mid-turn has died rather than gone quiet on a long tool call. */
const LIVE_TURN_MS = 10 * 60 * 1000;

/** The last *limit* user/assistant messages, with the tool rows that fall inside that window. */
export function windowMessages(entries: SessionMessage[], limit: number): SessionMessage[] {
  let start = entries.length;
  let count = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].role !== "tool") {
      count++;
      if (count > limit) break;
    }
    start = i;
  }
  return entries.slice(start);
}

/** Read the last `maxBytes` of a file, dropping a leading partial line. Cheap enough
 *  to run per-workspace in the status sweep without reading whole transcripts. */
export async function readFileTail(file: string, maxBytes = 131072): Promise<string> {
  const fh = await fs.open(file, "r");
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    let text = buf.toString("utf-8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      if (nl >= 0) text = text.slice(nl + 1);
    }
    return text;
  } finally {
    await fh.close();
  }
}

/**
 * The workspace list's agent signal. A live turn this process runs is working;
 * otherwise the state file the workspace's hooks write (agent_state.ts) says what
 * the session last did. A workspace whose hooks predate it falls back to the
 * transcript tail: the agent spoke last → needs-you if it asked, else done; a
 * fresh tool row or user message → working; anything else → idle. The tail
 * can't see a permission prompt; only a hook can. With `staleWorking`, a finished turn
 * overrides a `working` record: done, or idle when it failed.
 */
export async function signalFrom(
  key: string,
  dir: string,
  src: { sessionFile: string | null; updatedAt: string | null } | null,
  parse: (text: string) => SessionMessage[],
  opts: { staleWorking?: boolean } = {},
): Promise<{ signal: SessionSignal; lastActivity: string | null }> {
  const lastActivity = src?.updatedAt ?? null;
  const state = turnStatus(key).state;
  const signal = (agent: AgentState, at = lastActivity, question: string | null = null) => ({
    signal: { state, agent, at, question },
    lastActivity,
  });
  if (state === "running") return signal("working");
  const recorded = agentOf(readSessions(dir));
  // A headless `opencode run` exits before the plugin's Stop call finishes (seen on 2.2.5), so
  // a `working` record from that turn would stick; the turn runner knows the turn ended.
  // The record keeps its first `at` while it stays working, so it can predate the last turn.
  // shortcut: an interactive session working after that turn reads done until the daemon restarts or another turn runs; record the turn's end time if that shows up.
  if (
    opts.staleWorking &&
    (state === "done" || state === "failed") &&
    recorded?.agent === "working"
  )
    return signal(state === "done" ? "done" : "idle", recorded.at);
  if (recorded) return signal(recorded.agent, recorded.at, recorded.question);
  let last: SessionMessage | undefined;
  try {
    if (src?.sessionFile) last = parse(await readFileTail(src.sessionFile)).at(-1);
  } catch {
    /* best-effort — no signal */
  }
  if (!last || !lastActivity) return signal("idle");
  if (last.role === "assistant")
    return asksQuestion(last.text)
      ? signal("needs-you", lastActivity, questionOf(last.text))
      : signal("done");
  return signal(Date.now() - Date.parse(lastActivity) < LIVE_TURN_MS ? "working" : "idle");
}

/**
 * Whether a *bin* process whose args after the binary don't match *headless* runs with its cwd
 * inside *ws*: the hooks' record can miss an open session, and a headless resume beside it forks it
 * (SW-397, SW-488). Each adapter's `openIn` passes its own binary and headless form.
 * shortcut: Desktop sessions (the app's own cwd) and hosts without `ps`/`lsof` are not seen; they rely
 * on the record. Read /proc on Linux if a host without lsof needs it.
 */
export async function processOpenIn(ws: string, bin: string, headless: RegExp): Promise<boolean> {
  const ps = await runCapture("ps", ["-axo", "pid=,args="]).catch(() => null);
  const pids = (ps?.stdout ?? "")
    .split("\n")
    .map((l) => l.trim().match(/^(\d+) (\S+)(.*)$/))
    .filter((m) => m && path.basename(m[2]) === bin && !headless.test(m[3]))
    .map((m) => m?.[1]);
  if (!pids.length) return false;
  const root = await fs.realpath(ws).catch(() => ws);
  // lsof exits 1 when a listed pid has gone; what it printed for the rest still counts.
  const cwds = await runCapture("lsof", ["-a", "-d", "cwd", "-Fn", "-p", pids.join(",")]).catch(
    () => null,
  );
  return (cwds?.stdout ?? "")
    .split("\n")
    .some((l) => l.startsWith("n") && (l.slice(1) === root || l.slice(1).startsWith(`${root}/`)));
}
