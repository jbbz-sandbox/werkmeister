/**
 * Grok Build sessions on disk (SW-1538), as Grok 2.0.25 writes them under `~/.grok/agent-host/`:
 * `sessions/<id>/meta.json` records the folder the session started in, `sessions/<id>/usage.json`
 * its token totals, and `projects/<slug>/agent-transcripts/<id>/<id>.jsonl` its messages, with no
 * times or model. Grok 1.x kept another layout, which is not read.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WorkspaceError } from "../../errors.js";
import { rollUpUsage, type SessionReduction, type SessionTally } from "../claude/usage.js";
import { windowMessages } from "../sessions.js";
import type {
  SessionMessage,
  SessionSource,
  SessionTranscript,
  UsageTotals,
  WorkspaceUsage,
} from "../types.js";

function grokStore(): string {
  return path.join(process.env.GROK_HOME || path.join(os.homedir(), ".grok"), "agent-host");
}

interface GrokSession {
  id: string;
  cwd: string;
  createdAt: string | null;
  file: string;
  /** A refused turn leaves an empty transcript. */
  empty: boolean;
  mtime: Date;
}

const iso = (time: unknown): string | null => {
  const d = new Date(time as string | number);
  return time == null || Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** The sessions started in *dir* or a folder below it, newest transcript first. */
async function grokSessionsIn(dir: string): Promise<GrokSession[]> {
  const store = grokStore();
  const ids = await fs.readdir(path.join(store, "sessions")).catch(() => []);
  const roots = [...new Set([dir, await fs.realpath(dir).catch(() => dir)])];
  const owns = (cwd: string) => roots.some((r) => cwd === r || cwd.startsWith(r + path.sep));
  const out: GrokSession[] = [];
  for (const id of ids) {
    try {
      const meta = JSON.parse(
        await fs.readFile(path.join(store, "sessions", id, "meta.json"), "utf-8"),
      );
      const cwd = meta?.workspacePaths?.[0];
      if (typeof cwd !== "string" || !owns(cwd)) continue;
      const slug = cwd.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
      const file = path.join(store, "projects", slug, "agent-transcripts", id, `${id}.jsonl`);
      const { size, mtime } = await fs.stat(file);
      out.push({ id, cwd, createdAt: iso(meta.createdAtMs), file, empty: size === 0, mtime });
    } catch {
      /* not a session folder, or half written */
    }
  }
  return out.sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
}

const withMessages = async (dir: string) => (await grokSessionsIn(dir)).filter((s) => !s.empty);

const pick = (sessions: GrokSession[], sessionId?: string): GrokSession | null =>
  (sessionId && sessions.find((s) => s.id === sessionId)) || sessions[0] || null;

/** What the person typed: Grok wraps it in `<user_query>`, after a `<timestamp>`. */
function userText(text: string): string {
  const query = /<user_query>([\s\S]*)<\/user_query>/.exec(text);
  return (query ? query[1] : text.replace(/<timestamp>[\s\S]*?<\/timestamp>/, "")).trim();
}

function toolRow(part: any): string {
  const i = part.input ?? {};
  const detail = String(i.command ?? i.path ?? i.pattern ?? i.glob_pattern ?? "")
    .trim()
    .split("\n")[0];
  return detail ? `${part.name}: ${detail.slice(0, 120)}` : String(part.name);
}

/** A transcript's text as user / assistant messages and compact tool rows (`Shell: npm test`). */
export function parseGrokLines(text: string): SessionMessage[] {
  const out: SessionMessage[] = [];
  for (const line of text.split("\n")) {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue; // blank, or still being written
    }
    const role = e?.role;
    if ((role !== "user" && role !== "assistant") || !Array.isArray(e.message?.content)) continue;
    for (const part of e.message.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        const t = role === "user" ? userText(part.text) : part.text.trim();
        if (t) out.push({ role, text: t, timestamp: null });
      } else if (part?.type === "tool_use") {
        out.push({ role: "tool", text: toolRow(part), timestamp: null });
      }
    }
  }
  return out;
}

export async function grokTranscriptIn(
  dir: string,
  limit = 20,
  sessionId?: string,
): Promise<SessionTranscript> {
  const sessions = await withMessages(dir);
  const chosen = pick(sessions, sessionId);
  if (!chosen)
    return { sessionId: null, workspacePath: dir, messages: [], sessionCount: 0, updatedAt: null };
  let text: string;
  try {
    text = await fs.readFile(chosen.file, "utf-8");
  } catch (e) {
    throw new WorkspaceError(`Could not read session file: ${(e as Error).message}`);
  }
  return {
    sessionId: chosen.id,
    workspacePath: dir,
    messages: windowMessages(parseGrokLines(text), limit),
    sessionCount: sessions.length,
    updatedAt: chosen.mtime.toISOString(),
  };
}

/** Counts a session with no messages yet: the live tailer has to move to a new one before its first line. */
export async function grokSessionSourceIn(dir: string, sessionId?: string): Promise<SessionSource> {
  const sessions = await grokSessionsIn(dir);
  const chosen = pick(sessions, sessionId);
  return {
    workspacePath: dir,
    // The folder a new session's own folder appears in.
    projectDir: chosen ? path.dirname(path.dirname(chosen.file)) : null,
    sessionFile: chosen?.file ?? null,
    sessionId: chosen?.id ?? null,
    sessionCount: sessions.length,
    updatedAt: chosen?.mtime.toISOString() ?? null,
  };
}

export async function grokSessionStartDir(dir: string, sessionId: string): Promise<string | null> {
  return (await grokSessionsIn(dir)).find((s) => s.id === sessionId)?.cwd ?? null;
}

/** A session's first user message (≤80 chars), else its id's first 8 chars. */
async function title(s: GrokSession): Promise<string> {
  const text = await fs.readFile(s.file, "utf-8").catch(() => "");
  const first = parseGrokLines(text).find((m) => m.role === "user");
  return first ? first.text.replace(/\s+/g, " ").slice(0, 80) : s.id.slice(0, 8);
}

export async function grokListSessionsIn(
  dir: string,
): Promise<Array<{ sessionId: string; title: string; updatedAt: string; isNewest: boolean }>> {
  const sessions = await withMessages(dir);
  return Promise.all(
    sessions.map(async (s, i) => ({
      sessionId: s.id,
      title: await title(s),
      updatedAt: s.mtime.toISOString(),
      isNewest: i === 0,
    })),
  );
}

/** One session's `usage.json`. Its `inputTokens` includes the cached part. */
function reduceGrokUsage(usage: any, createdAt: string | null): SessionReduction {
  const byModel = new Map<string, UsageTotals>();
  for (const [model, u] of Object.entries<any>(usage?.session?.modelUsage ?? {})) {
    const cached = u.cachedReadTokens ?? 0;
    byModel.set(model, {
      input: (u.inputTokens ?? 0) - cached,
      output: u.outputTokens ?? 0,
      cacheCreation: u.cacheCreationTokens ?? 0,
      cacheRead: cached,
    });
  }
  return {
    byModel,
    firstTurn: createdAt,
    lastTurn: iso(usage?.turns?.at(-1)?.endedAt),
    turns: usage?.session?.turnCount ?? 0,
    models: [...byModel.keys()],
  };
}

export async function grokUsageForDir(name: string, dir: string): Promise<WorkspaceUsage> {
  const tallies: SessionTally[] = [];
  for (const s of await grokSessionsIn(dir)) {
    let usage: unknown;
    try {
      usage = JSON.parse(
        await fs.readFile(path.join(grokStore(), "sessions", s.id, "usage.json"), "utf-8"),
      );
    } catch {
      continue; // no turn finished
    }
    tallies.push({
      sessionId: s.id,
      title: await title(s),
      updatedAt: s.mtime.toISOString(),
      reduction: reduceGrokUsage(usage, s.createdAt),
    });
  }
  return rollUpUsage(name, tallies);
}
