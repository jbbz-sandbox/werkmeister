/** The one call shape every harness's stream is parsed into, so `evaluate` reads them all alike. */
import { patchPaths } from "werkmeister-core/gate";

export interface Call {
  /** What the call did: an edit, a file read, a skill load, or anything else. */
  tool: "edit" | "read" | "skill" | "other";
  /** The harness's own tool name. */
  name: string;
  /** Files an edit or read names, as the model wrote them (maybe relative). */
  paths: string[];
  /** The skill a skill call loads, without a plugin prefix. */
  skill: string | null;
  /** The call's input as text, for matching a path a shell command names. */
  text: string;
  /** null while no result arrived. */
  isError: boolean | null;
  result: string;
}

export interface Parsed {
  calls: Call[];
  /** How many skills the harness listed at start (Claude's init event), else null. */
  initSkillsCount: number | null;
  costUsd: number | null;
  tokens: { input: number; output: number } | null;
  numTurns: number | null;
  isError: boolean;
  /** False when the stream has no final result (killed, crashed). */
  finished: boolean;
}

export interface Runner {
  /** argv, run in the trial project. *maxUsd* ends the trial at that cost, on a harness that can. */
  command(prompt: string, model: string, proj: string, maxUsd?: number): string[];
  /** Extra environment for the child. */
  env?: Record<string, string>;
  /** What the run left beside its stream that the parser needs (Codex's session file); "" when nothing. */
  collect?(stdout: string, proj: string): Promise<string>;
  parse(stdout: string, extra: string): Parsed;
}

const EDIT = new Set([
  "edit",
  "write",
  "multiedit",
  "search_replace",
  "str_replace",
  "patch",
  "apply_patch",
  "create_file",
]);
const READ = new Set(["read", "read_file", "view"]);
const SKILL_FILE = /skills\/(w9r-[a-z0-9-]+)\/SKILL\.md/;

/** A call from a tool name and its input; a read or command naming a skill's SKILL.md counts as loading it. */
export function toCall(
  name: string,
  input: unknown,
  isError: boolean | null,
  result: string,
): Call {
  const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const text = typeof input === "string" ? input : JSON.stringify(args);
  const named = String(args.file_path ?? args.filePath ?? args.path ?? "");
  const lower = name.toLowerCase();
  // Codex code mode sends a patch inside JS source, with its newlines as `\n` escapes.
  const patch = text.includes("*** Begin Patch") ? patchPaths(text.replace(/\\n/g, "\n")) : [];
  if (patch.length || EDIT.has(lower))
    return {
      tool: "edit",
      name,
      paths: patch.length ? patch : named ? [named] : [],
      skill: null,
      text,
      isError,
      result,
    };
  if (lower === "skill") {
    const skill =
      String(args.skill ?? args.name ?? args.id ?? "")
        .split(":")
        .pop() || null;
    return { tool: "skill", name, paths: [], skill, text, isError, result };
  }
  const skillFile = SKILL_FILE.exec(text);
  if (skillFile)
    return {
      tool: "skill",
      name,
      paths: named ? [named] : [],
      skill: skillFile[1],
      text,
      isError,
      result,
    };
  if (READ.has(lower))
    return { tool: "read", name, paths: named ? [named] : [], skill: null, text, isError, result };
  return { tool: "other", name, paths: [], skill: null, text, isError, result };
}

/** Each JSON line of *stdout*; other lines skipped. */
export function jsonLines(stdout: string): any[] {
  return stdout.split("\n").flatMap((l) => {
    try {
      return l.trim() ? [JSON.parse(l)] : [];
    } catch {
      return [];
    }
  });
}

export const resultText = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((c) => (c && typeof c === "object" ? String((c as any).text ?? "") : ""))
        .join("\n")
    : String(content ?? "");
