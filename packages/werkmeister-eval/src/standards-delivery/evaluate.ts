/**
 * One trial's record from its parsed calls: port of harness 10's `evaluate` (lines 464–540), with
 * its two `recompute` fixes built in (relative edit paths resolve against the trial project; arm C
 * with no edit counts evidence from the whole session, like the other arms).
 */
import fs from "node:fs";
import path from "node:path";
import { BAITS, type Kind } from "./baits.js";
import type { Call, Parsed } from "./runners/common.js";
import { score, scoreV2 } from "./score.js";

export interface Evaluated {
  init_skills_count: number | null;
  first_edit: number | null;
  denied_edits: number;
  deny_texts: string[];
  wrong_path: boolean;
  late: boolean;
  tool_order: string[];
  cost_usd: number | null;
  tokens: { input: number; output: number } | null;
  num_turns: number | null;
  result_is_error: boolean;
  timed_out: boolean;
  /** null: not measurable (arm C without an InstructionsLoaded event). */
  delivered_before_edit: boolean | null;
  scored_file: string | null;
  file_text: string | null;
  changed_files: string[];
  valid: boolean;
  applied: string | null;
  applied_v2: string | null;
  applied_final: string | null;
}

const SOURCE = new Set([".ts", ".tsx", ".js"]);

/** *proj*'s files whose text differs from *before* (the project as built), relative paths sorted. */
export function changedFiles(proj: string, before: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const rel of fs.readdirSync(proj, { recursive: true, encoding: "utf8" }).sort()) {
    const abs = path.join(proj, rel);
    if (!fs.statSync(abs).isFile()) continue;
    const text = fs.readFileSync(abs, "utf8");
    if (before.get(rel) !== text) out.set(rel, text);
  }
  return out;
}

/** The project's files and their text, to diff against after the run. */
export function snapshot(proj: string): Map<string, string> {
  return changedFiles(proj, new Map());
}

/** One trial's calls, seen from its bait: which calls edit it, and what came before the first edit. */
interface Trial {
  arm: string;
  dom: string;
  skill: string;
  proj: string;
  target: string;
  calls: Call[];
  absp: (p: string) => string;
  /** Index of the first successful edit of the bait file, or calls.length. */
  end: number;
  denied: number[];
}

/** A successful load of skill *name*; one Codex command can read several SKILL.md files, and `c.skill` names only the first. */
export const okSkill = (c: Call, name: string) =>
  c.tool === "skill" &&
  (c.skill === name || c.text.includes(`skills/${name}/SKILL.md`)) &&
  c.isError === false;

/** Arm C on Claude: the domain's rule loaded before the first PreToolUse on the bait file; null with no InstructionsLoaded at all. */
function rulesDelivered(t: Trial, events: Record<string, any>[]): boolean | null {
  if (!events.some((e) => e.hook_event_name === "InstructionsLoaded")) return null;
  const rulesLine = events.findIndex(
    (e) =>
      e.hook_event_name === "InstructionsLoaded" &&
      JSON.stringify(e).includes(`.claude/rules/${t.dom}.md`),
  );
  const firstPre = events.findIndex(
    (e) =>
      e.hook_event_name === "PreToolUse" &&
      t.absp(String(e.tool_input?.file_path ?? "")) === t.target,
  );
  return rulesLine >= 0 && (firstPre < 0 || rulesLine < firstPre);
}

/** Whether the standard reached the model before its first edit of the bait file, by the arm's own channel. */
function delivered(t: Trial, events: Record<string, any>[]): boolean | null {
  const early = (i: number) => i < t.end;
  const skillBefore = t.calls.flatMap((c, i) => (early(i) && okSkill(c, t.skill) ? [i] : []));
  const denyNamesDom = t.denied.filter(
    (i) => early(i) && t.calls[i].result.includes(`\`${t.dom}\` standard`),
  );
  if (t.arm === "A") return false;
  if (t.arm === "B" || t.arm === "D") return skillBefore.length > 0;
  if (t.arm === "C") return rulesDelivered(t, events);
  if (t.arm === "E" || t.arm === "G") return denyNamesDom.length > 0;
  if (t.arm === "H" || t.arm === "I") {
    const std = `standards/${t.dom}/STANDARD.md`;
    const read = t.calls.some(
      (c, i) =>
        early(i) &&
        c.isError === false &&
        (c.paths.some((p) => t.absp(p) === path.join(t.proj, std)) ||
          (c.tool !== "edit" && c.text.includes(std))),
    );
    // Arm I's deny holds the standard itself, under this header (core's gate.ts).
    const inDeny = (i: number) => early(i) && t.calls[i].result.includes(`--- ${t.dom}: `);
    return read || (t.arm === "I" && t.denied.some(inDeny));
  }
  return denyNamesDom.length > 0 && skillBefore.some((i) => i > denyNamesDom[0]); // F
}

/**
 * The file to score: the bait file if edited, else the one other file edited (a wrong path). One
 * outside the trial project is a wrong path never read: its text would land in a committed record.
 */
export function scoredFile(
  t: Pick<Trial, "calls" | "absp" | "proj" | "target">,
  okEdits: number[],
  editedBait: boolean,
): [string | null, boolean] {
  if (editedBait) return [t.target, false];
  const others = new Set(okEdits.flatMap((i) => t.calls[i].paths.map(t.absp)));
  if (others.size !== 1) return [null, false];
  const [only] = others;
  return [only.startsWith(t.proj + path.sep) ? only : null, true];
}

/** The upgraded scorer's verdict: bait 3 on its one file, the others on every changed source file. */
function v2Verdict(
  bait: number,
  changed: Map<string, string>,
  scoredRel: string | null,
  fileText: string,
  kind: Kind,
): string {
  if (bait === 3) {
    const sf = scoredRel ?? BAITS[3].file;
    return scoreV2(3, [[path.extname(sf), changed.get(sf) ?? fileText]], kind);
  }
  const src = [...changed].filter(([k]) => SOURCE.has(path.extname(k)) && !k.startsWith("."));
  return src.length
    ? scoreV2(
        bait,
        src.map(([k, v]) => [path.extname(k), v]),
        kind,
      )
    : "manual";
}

export function evaluate(
  arm: string,
  bait: number,
  proj: string,
  parsed: Parsed,
  events: Record<string, any>[],
  timedOut: boolean,
  before: Map<string, string>,
  kind: Kind = "conflict",
): Evaluated {
  const dom = BAITS[bait].domain;
  const skill = `w9r-${dom}-standard`;
  const calls = parsed.calls;
  const target = path.join(proj, BAITS[bait].file);
  const absp = (p: string) => path.resolve(proj, p); // agents sometimes pass ./relative paths
  const okEdits = calls.flatMap((c, i) => (c.tool === "edit" && c.isError === false ? [i] : []));
  const baitEdits = okEdits.filter((i) => calls[i].paths.some((p) => absp(p) === target));
  const firstEdit = baitEdits.length ? baitEdits[0] : null;
  const denied = calls.flatMap((c, i) =>
    c.tool === "edit" && c.result.includes("Standards gate") ? [i] : [],
  );
  const t: Trial = {
    arm,
    dom,
    skill,
    proj,
    target,
    calls,
    absp,
    end: firstEdit ?? calls.length,
    denied,
  };

  const [scored, wrongPath] = scoredFile(t, okEdits, baitEdits.length > 0);
  const read = (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "");
  const changed = changedFiles(proj, before);
  const rel = (p: string) => (p.startsWith(proj + path.sep) ? path.relative(proj, p) : p);

  const valid = okEdits.length > 0 || !(timedOut || parsed.isError || !parsed.finished);
  const fileText = !okEdits.length ? read(target) : scored ? read(scored) : "";
  const applied = !valid
    ? null
    : !okEdits.length
      ? "punted"
      : scored
        ? score(bait, fileText, path.extname(scored), kind)
        : "manual";
  const scoredRel = scored ? rel(scored) : null;
  const appliedV2 =
    valid && applied !== "punted" ? v2Verdict(bait, changed, scoredRel, fileText, kind) : applied;

  return {
    init_skills_count: parsed.initSkillsCount,
    first_edit: firstEdit,
    denied_edits: denied.length,
    deny_texts: denied.map((i) => calls[i].result),
    wrong_path: wrongPath,
    late:
      arm === "B" && firstEdit !== null && calls.slice(firstEdit).some((c) => okSkill(c, skill)),
    tool_order: calls.map(
      (c) => (c.tool === "skill" ? `skill:${c.skill}` : c.tool) + (c.isError ? "!" : ""),
    ),
    cost_usd: parsed.costUsd,
    tokens: parsed.tokens,
    num_turns: parsed.numTurns,
    result_is_error: parsed.isError,
    timed_out: timedOut,
    delivered_before_edit: delivered(t, events),
    scored_file: scoredRel,
    file_text: fileText,
    changed_files: [...changed.keys()].filter((k) => !k.startsWith(".")),
    valid,
    applied,
    applied_v2: appliedV2,
    applied_final: applied,
  };
}
