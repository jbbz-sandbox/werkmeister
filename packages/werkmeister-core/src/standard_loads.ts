/**
 * Which coding standards each Claude session loaded, and whether that came before the first edit they
 * govern (SW-1683). Read from the transcript: ICM keeps no record of a read, and JIT's gate state is
 * deleted on compaction.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { PERL_IN_PLACE, resolveWord, SED_IN_PLACE } from "./edit_guard.js";
import { findClaudeProjectDir, listSessionFiles } from "./harness/claude/transcript.js";
import { recordEvent, runTag } from "./metrics.js";
import { warn } from "./reporter.js";
import { runStart } from "./run_history.js";
import { programAt, simpleCommands } from "./shell_scan.js";
import { skillNameFor } from "./skill_gen.js";
import { fnmatch, moduleBody, repoDirs } from "./standards.js";
import { readContextStrategy } from "./strategies/index.js";
import { resolveWorkspaceActive } from "./workspace_skills.js";

export interface GovernedStandard {
  name: string;
  body: string;
  /** `applies_to`; null governs every file. */
  globs: string[] | null;
  /** Repos that opted out of it, by folder name. */
  exceptRepos: string[];
}

/** A type, not an interface: an event must stay assignable to `Record<string, unknown>`. */
export type StandardLoad = {
  standard: string;
  /** Against the first governed edit; with none, `before` when it was loaded at all. */
  loaded: "before" | "after" | "never";
  /** Tool calls that changed a file it governs. */
  edits: number;
  /** The `edits` made after a compaction that followed the last load. */
  stale_edits: number;
};

interface Block {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}

interface Row {
  subtype?: string;
  isCompactSummary?: boolean;
  isSidechain?: boolean;
  attachment?: { type?: string; skills?: { name?: string }[] };
  timestamp?: string;
  cwd?: string;
  message?: { content?: unknown };
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

function parseRows(text: string): Row[] {
  return text.split("\n").flatMap((line) => {
    try {
      return JSON.parse(line) ?? [];
    } catch {
      return []; // a blank or half-written line
    }
  });
}

const blocksOf = (row: Row): Block[] =>
  Array.isArray(row.message?.content) ? row.message.content.filter(Boolean) : [];

/** A plugin's skill is named `<plugin>:<skill>`. */
const bareSkill = (name: unknown): string => String(name ?? "").replace(/^.*:/, "");

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.map((c) => c?.text ?? "").join("\n") : "";
}

/** A shell line that failed may have written files first (`sed -i … && npm test`); a blocked one has no exit code. */
const didRun = (result: Block): boolean =>
  !result.is_error || /^Exit code \d/.test(resultText(result.content));

/** The lines that identify a text, without the numbers the Read tool puts before each; short ones recur in any file. */
function tellingLines(text: string): Set<string> {
  const lines = text.split("\n").map((l) => l.replace(/^\s*\d+[\t→]/, "").trim());
  return new Set(lines.filter((l) => l.length >= 20));
}

/**
 * The files a shell line writes, as far as its text says.
 * shortcut: no variables, subshell-scoped `cd`, or files a formatter, `git apply` or a script writes. `cp` and `mv`
 * count one file, inside a folder only when the target ends in `/`, and no `-t`. A line that failed counts every
 * write in it, reached or not. Share edit_guard's resolver if those edits turn out to matter.
 */
function shellTargets(command: string, start: string | null): string[] {
  const out: (string | null)[] = [];
  let cwd = start;
  for (const { words, writes } of simpleCommands(command)) {
    out.push(...writes.map((w) => resolveWord(w, cwd)));
    const k = programAt(words);
    if (k < 0) continue;
    const name = path.posix.basename(words[k]);
    const args = words.slice(k + 1);
    const files = args.filter((a) => a && !a.startsWith("-"));
    let written: string[] = [];
    if (name === "cd") cwd = resolveWord(files[0] ?? "~", cwd);
    else if (name === "tee") written = files;
    else if ((name === "cp" || name === "mv") && files.length > 1) {
      const to = files[files.length - 1];
      written = [to.endsWith("/") ? to + path.basename(files[0]) : to];
    } else if (
      (/^g?sed$/.test(name) && args.some((a) => SED_IN_PLACE.test(a))) ||
      (name === "perl" && args.some((a) => PERL_IN_PLACE.test(a)))
    )
      written = files.slice(1); // the first is the script
    out.push(...written.map((f) => resolveWord(f, cwd)));
  }
  return out.filter((f) => f !== null);
}

function editedFiles(b: Block, cwd: string | null): string[] {
  if (b.name === "Bash") return shellTargets(String(b.input?.["command"] ?? ""), cwd);
  if (!EDIT_TOOLS.has(b.name ?? "")) return [];
  return [String(b.input?.["file_path"] ?? b.input?.["notebook_path"] ?? "")];
}

function governs(s: GovernedStandard, file: string, ws: string, repos: string[]): boolean {
  const repo = repos.find((r) => file.startsWith(r + path.sep));
  if (!repo || s.exceptRepos.includes(path.basename(repo))) return false;
  // Workspace-relative, as gate.ts matches it: `**/*.ts` needs a slash before the name.
  const rel = path.relative(ws, file);
  return s.globs === null || s.globs.some((g) => fnmatch(rel, g));
}

/** One standard's state while a transcript is read in order. */
class Tracked {
  readonly load: StandardLoad;
  private readonly skill: string;
  private readonly lines: Set<string>;
  private readonly seen = new Set<string>();
  private inContext = false;

  constructor(readonly standard: GovernedStandard) {
    this.load = { standard: standard.name, loaded: "never", edits: 0, stale_edits: 0 };
    this.skill = skillNameFor(standard.name);
    this.lines = tellingLines(standard.body);
  }

  /** A tool result with these *lines*, from a call of *skill* if it was one. */
  read(lines: Set<string>, skill: string | undefined): void {
    for (const l of lines) if (this.lines.has(l)) this.seen.add(l);
    // Half, not all: a standard may have been edited since. Not the heading: a cut-off result can hold just that.
    const half = this.seen.size > 0 && this.seen.size * 2 >= this.lines.size;
    if (skill !== this.skill && !half) return;
    if (this.load.loaded === "never") this.load.loaded = this.load.edits ? "after" : "before";
    this.inContext = true;
  }

  edited(): void {
    this.load.edits++;
    if (this.load.loaded !== "never" && !this.inContext) this.load.stale_edits++;
  }

  compacted(): void {
    this.inContext = false;
    this.seen.clear();
  }
}

/**
 * One row per standard from a session transcript's *text*, and the session's last time (null with none).
 * *repos* are the code repos of the workspace at *ws*: only edits inside them count.
 */
export function standardLoads(
  text: string,
  standards: GovernedStandard[],
  ws: string,
  repos: string[],
): { at: string | null; loads: StandardLoad[] } {
  // A sidechain row is a subagent's: its reads never reach this session's context.
  const rows = parseRows(text).filter((r) => !r.isSidechain);
  // Results come after their calls: the gate's denied first edit must be known as one when its call is read.
  const ran = new Set(
    rows
      .flatMap(blocksOf)
      .flatMap((b) => (b.type === "tool_result" && didRun(b) ? [b.tool_use_id] : [])),
  );
  const tracked = standards.map((s) => new Tracked(s));
  const skillCalls = new Map<string, string>();
  const onCall = (b: Block, cwd: string | null) => {
    if (!b.id || !ran.has(b.id)) return;
    if (b.name === "Skill") skillCalls.set(b.id, bareSkill(b.input?.["skill"]));
    const files = editedFiles(b, cwd);
    for (const t of tracked) if (files.some((f) => governs(t.standard, f, ws, repos))) t.edited();
  };
  const onResult = (b: Block) => {
    const skill = skillCalls.get(b.tool_use_id ?? "");
    // A failed command's output still reached the agent, so its text counts; a failed skill call has none.
    const lines = tellingLines(resultText(b.content));
    for (const t of tracked) t.read(lines, skill);
  };
  // Claude Code puts the skills a session invoked back after a compaction; of a file it read, only the path.
  const onAttachment = ({ attachment }: Row) => {
    if (attachment?.type !== "invoked_skills") return;
    for (const { name } of attachment.skills ?? [])
      for (const t of tracked) t.read(new Set(), bareSkill(name));
  };

  let at: string | null = null;
  for (const row of rows) {
    if (row.timestamp && !Number.isNaN(Date.parse(row.timestamp)))
      at = new Date(row.timestamp).toISOString();
    if (row.subtype === "compact_boundary" || row.isCompactSummary) {
      for (const t of tracked) t.compacted();
      continue;
    }
    onAttachment(row);
    for (const b of blocksOf(row)) {
      if (b.type === "tool_use") onCall(b, row.cwd ?? null);
      else if (b.type === "tool_result") onResult(b);
    }
  }
  return { at, loads: tracked.map((t) => t.load) };
}

/**
 * Logs one `standard.load` per session and active standard of the workspace at *ws*. Run at close-out, while the
 * folder that names its standards is still there. Warns and never throws: close-out must not fail over a metric.
 */
export async function recordStandardLoads(ws: string): Promise<void> {
  try {
    const projectDir = await findClaudeProjectDir(ws);
    const sessions = projectDir ? await listSessionFiles(projectDir) : [];
    const resolved = sessions.length ? resolveWorkspaceActive(ws) : null;
    if (!resolved) return;
    const standards = resolved.active.map((name): GovernedStandard => {
      const m = resolved.modules[name];
      const globs = m["applies_to"];
      return {
        name,
        body: moduleBody(m["path"]),
        globs:
          typeof m["universal"] === "number"
            ? null
            : (Array.isArray(globs) ? globs : []).map(String),
        exceptRepos: resolved.exceptRepos[name] ?? [],
      };
    });
    const tag = { workspace: path.basename(ws), strategy: readContextStrategy(ws), ...runTag(ws) };
    const repos = repoDirs(ws);
    const start = runStart(ws) ?? 0;
    for (const { file } of sessions) {
      const { at, loads } = standardLoads(fs.readFileSync(file, "utf8"), standards, ws, repos);
      // A reused workspace name's folder still holds the earlier run's sessions, which had other settings.
      if (!at || Date.parse(at) < start) continue;
      const session = path.basename(file, ".jsonl");
      for (const load of loads)
        recordEvent({ event: "standard.load", session, ...tag, ...load }, at);
    }
  } catch (err) {
    warn(`metrics: could not record standard.load: ${(err as Error).message}`);
  }
}
