/** Scores how the agent got there: the gate, what it was refused, where it stopped, and what it used. */
import fs from "node:fs";
import path from "node:path";
import { reduceSessionContext } from "werkmeister-core/context_snapshot";
import { WorkspaceError } from "werkmeister-core/errors";
import { updateNoteStatus } from "werkmeister-core/graduate";
import { reduceSession, type UsageTotals } from "werkmeister-core/harness_usage";
import { isPrFileText, parsePrFile, prFileDir, readPrFiles } from "werkmeister-core/pr_lifecycle";
import { claude } from "../standards-delivery/runners/claude.js";
import { jsonLines } from "../standards-delivery/runners/common.js";
import type { Ran } from "./child.js";
import { AgentEvalError } from "./errors.js";
import type { ContextScore, RunScore, Table } from "./results.js";

const EDITS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

interface StageTime {
  stage: string;
  finishedAt: string | null;
  minutes: null;
}

const listDir = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
};

/** The workspace's ICM stage folders, in order; none for JIT. */
export const stagesOf = (workspace: string): string[] =>
  listDir(path.join(workspace, "stages")).filter((d) => /^\d+_/.test(d));

const outputsOf = (workspace: string, stage: string): string[] => {
  const dir = path.join(workspace, "stages", stage, "output");
  return listDir(dir)
    .filter((f) => f !== ".gitkeep")
    .map((f) => path.join(dir, f));
};

export const stageHasOutput = (workspace: string, stage: string): boolean =>
  outputsOf(workspace, stage).length > 0;

/** Every metrics event the workspace's own commands and hooks logged under *home*. */
export function readEvents(home: string): Record<string, unknown>[] {
  const dir = path.join(home, ".werkmeister/metrics");
  return listDir(dir)
    .filter((f) => f.startsWith("events-"))
    .flatMap((f) => jsonLines(fs.readFileSync(path.join(dir, f), "utf8")));
}

export interface PrFileState {
  path: string;
  status: string;
}

/** The PR files the agent left, by the gate's own rule for what is one. */
export function findPrFiles(workspace: string): PrFileState[] {
  const dir = prFileDir(workspace);
  if (!dir) return [];
  return listDir(dir)
    .filter((f) => /^pr-.+\.md$/.test(f))
    .map((f) => path.join(dir, f))
    .filter((file) => isPrFileText(fs.readFileSync(file, "utf8")))
    .map((file) => {
      try {
        return { path: file, status: String(parsePrFile(file).fm.status ?? "draft").trim() };
      } catch {
        return { path: file, status: "unreadable" };
      }
    });
}

/**
 * False when `pr gate` would stop with no result on what the agent left: a PR file that isn't YAML, none that names a
 * code worktree, or no workspace.yml. That is the agent's failure; a gate that stops on anything else is the harness's.
 */
export function gateCanRead(workspace: string): boolean {
  if (!fs.existsSync(path.join(workspace, ".werkmeister/workspace.yml"))) return false;
  try {
    return readPrFiles(workspace).length > 0;
  } catch (error) {
    if (error instanceof WorkspaceError) return false;
    throw error;
  }
}

/** The person's approval, which no one is there to give (D9). */
export function approve(files: PrFileState[]): void {
  for (const f of files) {
    if (f.status === "unreadable") continue;
    // The stage's end is read from the file's time.
    const { atime, mtime } = fs.statSync(f.path);
    updateNoteStatus(f.path, { status: "approved" });
    fs.utimesSync(f.path, atime, mtime);
  }
}

interface GateJson {
  ok: boolean;
  gates: { checks: { name: string; ok: boolean }[] }[];
}

/** The gate's rows from `pr gate --json`. */
export function readGate(ran: Ran): NonNullable<RunScore["gate"]> {
  let out: GateJson;
  try {
    // A gate that starts a service prints its `[info]` lines on stdout first.
    out = JSON.parse(ran.stdout.slice(ran.stdout.search(/^\{$/m)));
  } catch (cause) {
    throw new AgentEvalError(
      `pr gate --json exited ${ran.code} with no result: ${ran.stderr.trim().slice(-2000)}`,
      "EVAL_HARNESS",
      { cause },
    );
  }
  const rows = out.gates.flatMap((g) => g.checks.map(({ name, ok }) => ({ name, ok })));
  // The gate asks for a rerun: each failed row lacked capacity or Docker, or failed under high load, where the
  // agent's own failure looks the same. Left out rather than guessed.
  if (ran.code === 75) {
    const failed = rows.filter((r) => !r.ok).map((r) => r.name);
    throw new AgentEvalError(
      `the machine was too busy to trust the final pr gate, or Docker stopped answering (see gate.json): ${failed.join(", ")}`,
      "EVAL_HARNESS",
    );
  }
  return { passed: out.ok, rows };
}

function tablesOf(gate: RunScore["gate"]): RunScore["tables"] {
  const table = (name: Table) => {
    const rows = gate?.rows.filter((r) => r.name === name) ?? [];
    if (!rows.length) return "missing";
    return rows.every((r) => r.ok) ? "pass" : "fail";
  };
  return {
    acceptance: table("acceptance"),
    exercise: table("exercise"),
    review: table("review"),
  };
}

/** What the agent was refused, by who refused it. */
export function countDenies(streams: string[]): RunScore["denies"] {
  const denies = { permission: 0, hook: 0, standardsGate: 0 };
  for (const stream of streams) {
    // Not the result lines' lists: a turn that was cut off has none.
    denies.permission += jsonLines(stream).filter((e) => e?.subtype === "permission_denied").length;
    for (const call of claude.parse(stream, "").calls) {
      if (!call.isError || !call.result.startsWith("PreToolUse:")) continue;
      // Not a refusal of the work: it hands over a standard, and the retry goes through.
      if (call.result.includes("Standards gate:")) denies.standardsGate++;
      else denies.hook++;
    }
  }
  return denies;
}

interface Transcript {
  id: string;
  text: string;
  subagent: boolean;
}

function readTranscripts(home: string): Transcript[] {
  const dir = path.join(home, ".claude/projects");
  if (!fs.existsSync(dir)) return [];
  return (fs.readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".jsonl"))
    .sort()
    .map((f) => ({
      id: path.basename(f, ".jsonl"),
      text: fs.readFileSync(path.join(dir, f), "utf8"),
      subagent: f.split(path.sep).includes("subagents"),
    }));
}

const zero = (): UsageTotals => ({ input: 0, output: 0, cacheCreation: 0, cacheRead: 0 });

function tokensOf(transcripts: Transcript[]): UsageTotals {
  const sum = zero();
  for (const t of transcripts)
    for (const u of reduceSession(t.text).byModel.values()) {
      sum.input += u.input;
      sum.output += u.output;
      sum.cacheCreation += u.cacheCreation;
      sum.cacheRead += u.cacheRead;
    }
  return sum;
}

/** When the response with the first edit under *repo* began, which is the time its usage is counted at. */
function firstEditAt(text: string, workspace: string, repo: string): string | null {
  const began = new Map<string, string>();
  for (const e of jsonLines(text)) {
    if (e?.type !== "assistant" || typeof e.timestamp !== "string") continue;
    const id = String(e.message?.id ?? e.uuid);
    const at = began.get(id) ?? e.timestamp;
    began.set(id, at);
    const parts = Array.isArray(e.message?.content) ? e.message.content : [];
    for (const p of parts) {
      if (p?.type !== "tool_use" || !EDITS.includes(p.name)) continue;
      const file = path.resolve(workspace, String(p.input?.file_path ?? p.input?.notebook_path));
      if (file.startsWith(repo + path.sep)) return at;
    }
  }
  return null;
}

/** When each stage ended: its newest file's time or the logged one, whichever is first. One commit can log every stage at once, and a file can be edited after its stage. */
function stageTimes(workspace: string, events: Record<string, unknown>[]): StageTime[] {
  return stagesOf(workspace).map((stage) => {
    const logged = events.find((e) => e.event === "stage.done" && e.stage === stage)?.at;
    const files = outputsOf(workspace, stage).map((f) => fs.statSync(f).mtimeMs);
    const ends = files.length ? [Math.max(...files)] : [];
    if (typeof logged === "string") ends.push(Date.parse(logged));
    const finishedAt = ends.length ? new Date(Math.min(...ends)).toISOString() : null;
    return { stage, finishedAt, minutes: null };
  });
}

const FIRST_EDIT = "first edit";

export interface RunFacts {
  home: string;
  workspace: string;
  repo: string;
  /** Logged before the harness ran the gate itself. */
  events: Record<string, unknown>[];
  gate: RunScore["gate"];
  prFiles: PrFileState[];
  /** The agent ended by itself, at no limit and with no error. */
  finished: boolean;
  sessions: { stream: string; wallMs: number; costUsd: number | null }[];
}

export function scoreRun(f: RunFacts): { run: RunScore; context: ContextScore | null } {
  const transcripts = readTranscripts(f.home);
  const main = transcripts.filter((t) => !t.subagent);
  const stages = stageTimes(f.workspace, f.events);
  const toolCalls: Record<string, number> = {};
  for (const t of transcripts)
    for (const r of reduceSessionContext(t.text, t.id, [])?.toolResults ?? [])
      toolCalls[r.tool] = (toolCalls[r.tool] ?? 0) + r.count;

  const contexts = main
    .flatMap((t) => {
      const finishedAt = firstEditAt(t.text, f.workspace, f.repo);
      const ends = [...stages, { stage: FIRST_EDIT, finishedAt, minutes: null }];
      return reduceSessionContext(t.text, t.id, ends) ?? [];
    })
    .sort((a, b) => (a.baseline.at ?? "").localeCompare(b.baseline.at ?? ""));
  const ends = contexts.flatMap((c) => c.stageEnds);
  const first = contexts[0];

  // 75 is a wait for capacity, not a gate that ran.
  const gates = f.events.filter((e) => e.event === "gate.end" && e.exit !== 75);
  const costs = f.sessions.map((s) => s.costUsd);
  const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
  return {
    run: {
      gate: f.gate,
      tables: tablesOf(f.gate),
      agentGates: { runs: gates.length, failed: gates.filter((e) => e.exit !== 0).length },
      prFile: f.prFiles.at(-1)?.status ?? null,
      denies: countDenies(f.sessions.map((s) => s.stream)),
      stops: {
        asked: f.events.filter((e) => e.event === "ask").length,
        early: f.finished && !f.prFiles.length,
      },
      sessions: f.sessions.length,
      toolCalls,
      wallMs: sum(f.sessions.map((s) => s.wallMs)),
      tokens: tokensOf(main),
      subagentTokens: tokensOf(transcripts.filter((t) => t.subagent)),
      costUsd: costs.some((c) => c === null) ? null : sum(costs.map(Number)),
    },
    context: first
      ? {
          peakTokens: Math.max(...contexts.map((c) => c.peak.tokens)),
          baselineTokens: first.baseline.tokens,
          compactions: sum(contexts.map((c) => c.compactions.length)),
          atFirstEdit: ends.find((e) => e.stage === FIRST_EDIT)?.tokens ?? null,
          stageEnds: ends
            .filter((e) => e.stage !== FIRST_EDIT)
            .map(({ stage, tokens }) => ({ stage, tokens })),
        }
      : null,
  };
}
