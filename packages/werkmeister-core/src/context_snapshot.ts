/**
 * The context snapshot close-out leaves beside usage.md (SW-318): `context.json` for tools (the
 * SW-403 metrics board), `context.md` for people. How full each session's context window got, what
 * filled it and when it compacted; like usage.md, the transcripts are gone once the folder is.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { readSessions, STALE_SESSION_MS } from "./agent_state.js";
import { type ContextBaseline, parseContextReport, readBaseline } from "./context_report.js";
import { findClaudeProjectDir, listSessionFiles } from "./harness/claude/transcript.js";
import { reduceSession } from "./harness/claude/usage.js";
import { issueIdOf } from "./issue_tracker.js";
import { type RequestRecord, type StartingContext, startingContext } from "./starting_context.js";
import { formatTokens, type StageTiming, stageTimings } from "./usage_snapshot.js";
import { readWorkspaceField } from "./workspace_fields.js";

export { type ContextBaseline, parseContextReport };

export interface Compaction {
  turn: number;
  at: string | null;
  stage: string | null;
  trigger: string | null;
  before: number | null;
  after: number | null;
}

export interface SessionContext {
  sessionId: string;
  /** Still open now (SW-1780), so a reader doesn't take an ended session's figure as its own. */
  running?: boolean;
  model: string | null;
  turns: number;
  window: number | null;
  peak: { tokens: number; pct: number | null; turn: number; at: string | null };
  baseline: { tokens: number; at: string | null };
  /** What `baseline.tokens` is made of (SW-1747); null when the transcript doesn't tell. */
  startingContext: StartingContext | null;
  compactions: Compaction[];
  toolResults: Array<{ tool: string; count: number; estTokens: number }>;
  largestResults: Array<{
    tool: string;
    target: string | null;
    estTokens: number;
    at: string | null;
  }>;
  stageEnds: Array<{ stage: string; tokens: number; at: string }>;
}

export interface ContextSnapshot {
  schema: 1;
  workspace: string;
  ticket: string | null;
  /** `open`: read before close-out (`workspace context`, SW-1090), never written to a file. */
  outcome: "shipped" | "abandoned" | "open";
  closedAt: string;
  summary: {
    sessions: number;
    maxPeakPct: number | null;
    maxPeakTokens: number;
    compactions: number;
    contextStrategy: string | null;
  };
  /** Keyed by session model; null when `/context` could not be read for it. */
  baselines: Record<string, ContextBaseline | null>;
  sessions: SessionContext[];
  note?: string;
}

const NO_TRANSCRIPTS = "no Claude Code transcripts found for this workspace";
const LARGEST = 10;

interface Part {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  text?: string;
}

// shortcut: chars/4, no tokenizer is installed; swap in one if the per-tool split needs to be exact.
const estTokens = (content: unknown): number => {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((p: Part) => (p?.type === "text" ? (p.text ?? "") : "")).join("")
        : "";
  return Math.ceil(text.length / 4);
};

function targetOf(input: Record<string, unknown> | undefined): string | null {
  for (const k of ["file_path", "command", "pattern", "url", "description"]) {
    const v = input?.[k];
    if (typeof v === "string" && v) return v.slice(0, 80);
  }
  return null;
}

/** One transcript's context figures, with no window known yet; null when it has no usage turn. */
export function reduceSessionContext(
  text: string,
  sessionId: string,
  stages: StageTiming[],
): SessionContext | null {
  const turns: Array<{ tokens: number; at: string | null }> = [];
  const models = new Map<string, number>();
  const compactions: Compaction[] = [];
  const uses = new Map<string, { name: string; input?: Record<string, unknown> }>();
  const byTool = new Map<string, { count: number; estTokens: number }>();
  const results: SessionContext["largestResults"] = [];
  const requestRecords: RequestRecord[] = [];
  // One response spans several lines, each repeating its usage (SW-1753).
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e: {
      type?: string;
      subtype?: string;
      timestamp?: string;
      compactMetadata?: { trigger?: string; preTokens?: number; postTokens?: number };
      message?: {
        id?: string;
        model?: string;
        usage?: Record<string, number>;
        content?: unknown;
      };
    };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const at = typeof e.timestamp === "string" ? e.timestamp : null;
    const parts = Array.isArray(e.message?.content) ? (e.message.content as Part[]) : [];
    if (String(e.type).startsWith("api-request") && !turns.some((t) => t.tokens))
      requestRecords.push(e as RequestRecord);
    if (e.type === "assistant") {
      for (const p of parts)
        if (p?.type === "tool_use" && p.id)
          uses.set(p.id, { name: p.name ?? "unknown", input: p.input });
      const u = e.message?.usage;
      const model = e.message?.model;
      if (!u || !model) continue;
      const id = e.message?.id;
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      models.set(model, (models.get(model) ?? 0) + 1);
      turns.push({
        tokens:
          (u.input_tokens ?? 0) +
          (u.cache_read_input_tokens ?? 0) +
          (u.cache_creation_input_tokens ?? 0),
        at,
      });
    } else if (e.type === "system" && e.subtype === "compact_boundary") {
      const m = e.compactMetadata ?? {};
      compactions.push({
        turn: turns.length,
        at,
        stage: (at && stages.find((s) => s.finishedAt && s.finishedAt > at)?.stage) || null,
        trigger: m.trigger ?? null,
        before: m.preTokens ?? null,
        after: m.postTokens ?? null,
      });
    } else if (e.type === "user") {
      for (const p of parts) {
        if (p?.type !== "tool_result") continue;
        const use = uses.get(p.tool_use_id ?? "");
        const tool = use?.name ?? "unknown";
        const n = estTokens(p.content);
        const t = byTool.get(tool) ?? { count: 0, estTokens: 0 };
        t.count++;
        t.estTokens += n;
        byTool.set(tool, t);
        results.push({ tool, target: targetOf(use?.input), estTokens: n, at });
      }
    }
  }
  // A call that failed leaves a turn of 0 tokens.
  const first = turns.find((t) => t.tokens) ?? turns[0];
  if (!first) return null;
  let peak = 0;
  turns.forEach((t, i) => {
    if (t.tokens > (turns[peak]?.tokens ?? 0)) peak = i;
  });
  const firstAt = turns.find((t) => t.at)?.at ?? null;
  const lastAt = turns.filter((t) => t.at).at(-1)?.at ?? null;
  const stageEnds = stages.flatMap(({ stage, finishedAt }) => {
    if (!finishedAt || !firstAt || !lastAt || finishedAt < firstAt || finishedAt > lastAt)
      return [];
    const last = turns.filter((t) => t.at && t.at <= finishedAt).at(-1);
    return last ? [{ stage, tokens: last.tokens, at: finishedAt }] : [];
  });
  return {
    sessionId,
    model: [...models].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
    turns: turns.length,
    window: null,
    peak: {
      tokens: turns[peak]?.tokens ?? 0,
      pct: null,
      turn: peak + 1,
      at: turns[peak]?.at ?? null,
    },
    baseline: { tokens: first.tokens, at: first.at },
    startingContext: startingContext(requestRecords, first.tokens),
    compactions,
    toolResults: [...byTool]
      .map(([tool, t]) => ({ tool, ...t }))
      .sort((a, b) => b.estTokens - a.estTokens),
    largestResults: results.sort((a, b) => b.estTokens - a.estTokens).slice(0, LARGEST),
    stageEnds,
  };
}

const pctOf = (tokens: number, window: number | null) =>
  window ? Math.round((1000 * tokens) / window) / 10 : null;

export async function buildContextSnapshot(
  ws: string,
  name: string,
  cfg: Record<string, unknown>,
  outcome: ContextSnapshot["outcome"],
  closedAt = new Date().toISOString(),
): Promise<ContextSnapshot> {
  const sessions: SessionContext[] = [];
  const baselines: ContextSnapshot["baselines"] = {};
  let note: string | undefined;
  try {
    const dir = await findClaudeProjectDir(ws);
    const files = dir ? await listSessionFiles(dir) : [];
    const texts = files.map((f) => ({
      id: path.basename(f.file, ".jsonl"),
      text: fs.readFileSync(f.file, "utf8"),
    }));
    // The same first turn usage.md's stage clock starts from.
    const firstTurn =
      texts
        .map((t) => reduceSession(t.text))
        .filter((r) => r.turns)
        .flatMap((r) => r.firstTurn ?? [])
        .sort()[0] ?? null;
    const stages = stageTimings(ws, firstTurn);
    // As lifecycle's liveSessions, which can't be imported here without a cycle.
    const live = new Set(
      Object.entries(readSessions(ws))
        .filter(([, s]) => Date.now() - Date.parse(s.last ?? s.at) < STALE_SESSION_MS)
        .map(([id]) => id),
    );
    for (const { id, text } of texts) {
      const s = reduceSessionContext(text, id, stages);
      if (s) sessions.push({ ...s, ...(live.has(id) && { running: true }) });
    }
    for (const model of new Set(sessions.map((s) => s.model).filter((m): m is string => !!m))) {
      try {
        baselines[model] = await readBaseline(ws, model);
      } catch (e) {
        baselines[model] = null;
        note ??= `context breakdown not read: ${(e as Error).message}`;
      }
    }
    for (const s of sessions) {
      s.window = (s.model && baselines[s.model]?.window) || null;
      s.peak.pct = pctOf(s.peak.tokens, s.window);
    }
  } catch (e) {
    // Close-out must not fail over a report.
    note = `context not read: ${(e as Error).message}`;
  }
  if (!sessions.length) note ??= NO_TRANSCRIPTS;
  const pcts = sessions.map((s) => s.peak.pct).filter((p): p is number => p != null);
  const strategy = cfg["context_strategy"];
  return {
    schema: 1,
    workspace: name,
    ticket: issueIdOf(cfg) || null,
    outcome,
    closedAt,
    summary: {
      sessions: sessions.length,
      maxPeakPct: pcts.length ? Math.max(...pcts) : null,
      maxPeakTokens: Math.max(0, ...sessions.map((s) => s.peak.tokens)),
      compactions: sessions.reduce((n, s) => n + s.compactions.length, 0),
      contextStrategy: typeof strategy === "string" && strategy ? strategy : null,
    },
    baselines,
    sessions,
    ...(note ? { note } : {}),
  };
}

/** The run so far, for the post-mortem: close-out writes the files only after `postmortem.md` exists. Writes nothing. */
export function currentContext(ws: string): Promise<ContextSnapshot> {
  const cfg = Object.fromEntries(
    ["context_strategy", "issue_id", "jira_id", "github_issue"].map((k) => [
      k,
      readWorkspaceField(ws, k),
    ]),
  );
  return buildContextSnapshot(ws, path.basename(ws), cfg, "open");
}

export function contextSummary(s: ContextSnapshot): string {
  if (!s.summary.sessions) return "Context: no transcripts found";
  const top = [...s.sessions].sort((a, b) => b.peak.tokens - a.peak.tokens)[0];
  const peak =
    top?.peak.pct != null && top.window
      ? `peak ${top.peak.pct}% (${formatTokens(top.peak.tokens)} / ${formatTokens(top.window)})`
      : `peak ${formatTokens(s.summary.maxPeakTokens)}`;
  const n = s.summary.compactions;
  const k = s.summary.sessions;
  return `Context: ${peak}, ${n} compaction${n === 1 ? "" : "s"} across ${k} session${k === 1 ? "" : "s"}`;
}

export function renderContextMd(s: ContextSnapshot): string {
  const cell = (v: unknown) =>
    v === null || v === undefined || v === "" ? "—" : String(v).replace(/\|/g, "\\|");
  const n = (v: number | null) => (v == null ? "—" : v.toLocaleString("en-US"));
  const pct = (v: number | null) => (v == null ? "—" : `${v}%`);
  const table = (head: string, rows: string[]) =>
    rows.length ? [head, ...rows, ""] : ["None.", ""];
  const sum = s.summary;
  const out = [
    "# Context",
    "",
    contextSummary(s),
    "",
    "## Summary",
    "",
    "| sessions | max peak % | max peak tokens | compactions | context_strategy |",
    "|---|---|---|---|---|",
    `| ${sum.sessions} | ${pct(sum.maxPeakPct)} | ${n(sum.maxPeakTokens)} | ${sum.compactions} | ${cell(sum.contextStrategy)} |`,
    "",
    ...(s.note ? [`Note: ${s.note}`, ""] : []),
    "## Sessions",
    "",
    ...table(
      "| session | model | turns | window | baseline | peak | peak % | peak turn | compactions |\n|---|---|---|---|---|---|---|---|---|",
      s.sessions.map(
        (x) =>
          `| ${x.sessionId}${x.running ? " (running)" : ""} | ${cell(x.model)} | ${x.turns} | ${n(x.window)} | ${n(x.baseline.tokens)} | ${n(x.peak.tokens)} | ${pct(x.peak.pct)} | ${x.peak.turn} | ${x.compactions.length} |`,
      ),
    ),
  ];
  const startingContextRows = ({ baseline, startingContext: c }: SessionContext): string[] => {
    const measured = `First turn: ${n(baseline.tokens)} tokens (measured)`;
    if (!c) return ["### Starting context", "", `${measured}; breakdown unavailable.`, ""];
    const items = c.groups.flatMap((g) =>
      g.parts.flatMap((p) => p.items.map((i) => ({ ...i, part: `${g.name}: ${p.name}` }))),
    );
    const omitted = c.accountMemoryOmitted
      ? "account memory text, which the transcript leaves out, and "
      : "";
    return [
      "### Starting context",
      "",
      `${measured}. The parts are estimates: ${c.method}.`,
      "",
      ...table("| part | est. tokens |\n|---|---|", [
        ...c.groups.flatMap((g) => [
          `| **${g.name}** | ${n(g.estTokens)} |`,
          ...g.parts.map((p) => `| ${g.name}: ${cell(p.name)} | ${n(p.estTokens)} |`),
        ]),
        `| **Not recorded** | ${n(c.notRecorded)} |`,
        `| **Total (measured)** | ${n(baseline.tokens)} |`,
      ]),
      `Not recorded is the total minus the estimates: ${omitted}the estimate error.${c.notRecorded < 0 ? " The estimates exceed the total." : ""}`,
      "",
      "### Largest starting items",
      "",
      ...table(
        "| item | part | est. tokens |\n|---|---|---|",
        items
          .sort((a, b) => b.estTokens - a.estTokens)
          .slice(0, LARGEST)
          .map((i) => `| ${cell(i.name)} | ${cell(i.part)} | ${n(i.estTokens)} |`),
      ),
    ];
  };
  for (const x of s.sessions)
    out.push(
      `## Session ${x.sessionId}`,
      "",
      ...startingContextRows(x),
      "### Compactions",
      "",
      ...table(
        "| turn | at | stage | trigger | before | after |\n|---|---|---|---|---|---|",
        x.compactions.map(
          (c) =>
            `| ${c.turn} | ${cell(c.at)} | ${cell(c.stage)} | ${cell(c.trigger)} | ${n(c.before)} | ${n(c.after)} |`,
        ),
      ),
      "### Context at stage end",
      "",
      ...table(
        "| stage | finished | context |\n|---|---|---|",
        x.stageEnds.map((e) => `| ${e.stage} | ${e.at} | ${n(e.tokens)} |`),
      ),
      "### Tool results by tool (est. tokens)",
      "",
      ...table(
        "| tool | results | est. tokens |\n|---|---|---|",
        x.toolResults.map((t) => `| ${cell(t.tool)} | ${t.count} | ${n(t.estTokens)} |`),
      ),
      "### Largest results",
      "",
      ...table(
        "| tool | target | est. tokens | at |\n|---|---|---|---|",
        x.largestResults.map(
          (r) => `| ${cell(r.tool)} | ${cell(r.target)} | ${n(r.estTokens)} | ${cell(r.at)} |`,
        ),
      ),
    );
  for (const [model, b] of Object.entries(s.baselines)) {
    out.push(
      `## Baseline breakdown: ${model} (from /context ${s.outcome === "open" ? "now" : "at close-out"})`,
      "",
    );
    if (!b) {
      out.push("Not read.", "");
      continue;
    }
    const rows = (head: string, list: Array<{ cells: unknown[]; tokens: number }>) =>
      table(
        head,
        list.map((r) => `| ${r.cells.map(cell).join(" | ")} | ${n(r.tokens)} |`),
      );
    out.push(
      `Window: ${n(b.window)}`,
      "",
      "### Categories",
      "",
      ...rows(
        "| category | tokens |\n|---|---|",
        b.categories.map((r) => ({ cells: [r.name], tokens: r.tokens })),
      ),
      "### MCP servers",
      "",
      ...rows(
        "| server | tokens |\n|---|---|",
        b.mcpServers.map((r) => ({ cells: [r.server], tokens: r.tokens })),
      ),
      "### MCP tools",
      "",
      ...rows(
        "| tool | server | tokens |\n|---|---|---|",
        b.mcpTools.map((r) => ({ cells: [r.tool, r.server], tokens: r.tokens })),
      ),
      "### Memory files",
      "",
      ...rows(
        "| type | path | tokens |\n|---|---|---|",
        b.memoryFiles.map((r) => ({ cells: [r.type, r.path], tokens: r.tokens })),
      ),
      "### Custom agents",
      "",
      ...rows(
        "| agent | tokens |\n|---|---|",
        b.agents.map((r) => ({ cells: [r.name], tokens: r.tokens })),
      ),
      "### Skills",
      "",
      ...rows(
        "| skill | tokens |\n|---|---|",
        b.skills.map((r) => ({ cells: [r.name], tokens: r.tokens })),
      ),
    );
  }
  return out.join("\n");
}

/**
 * Write `context.json` + `context.md` into *ws* and return the closeout.md line. A retry keeps the
 * first snapshot, as usage.json does.
 */
export async function writeContextSnapshot(
  ws: string,
  name: string,
  cfg: Record<string, unknown>,
  outcome: ContextSnapshot["outcome"],
): Promise<string> {
  const jsonFile = path.join(ws, "context.json");
  if (fs.existsSync(jsonFile)) {
    try {
      return `${contextSummary(JSON.parse(fs.readFileSync(jsonFile, "utf8")))}; see context.md`;
    } catch {
      return "Context: see context.md";
    }
  }
  const snapshot = await buildContextSnapshot(ws, name, cfg, outcome);
  fs.writeFileSync(path.join(ws, "context.md"), renderContextMd(snapshot));
  fs.writeFileSync(jsonFile, `${JSON.stringify(snapshot, null, 2)}\n`);
  return `${contextSummary(snapshot)}; see context.md`;
}
