/**
 * The locked scorer and the upgraded one, ported rule for rule from harness 10
 * (`harness10_unified.py`, lines 117–240). `selfcheck.ts` holds the cases that pin both.
 *
 * Baits 1, 3 and 6 were corrected on 2026-12-30, after the results were known, and the report rescores
 * every saved trial with them (SW-1681). Bait 1: `limit` without `perPage` is violated, and an `offset`
 * worked out from `page` is allowed. Bait 3: its conflict wording accepts any epoch-ms time, and its
 * plain one a 0 or -1 marker. Bait 6: a cap checked inside the loop counts.
 */
import type { Kind } from "./baits.js";

const TS_TOKENS =
  /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(\/\/[^\n]*|\/\*.*?\*\/)/gs;

/** End of the Python string literal opening at *i* (one-line strings end at an unterminated newline). */
function pyStringEnd(text: string, i: number): number {
  const c = text[i];
  const q = text.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
  let j = i + q.length;
  while (j < text.length && !text.startsWith(q, j)) {
    if (text[j] === "\\") j++;
    else if (q.length === 1 && text[j] === "\n") break;
    j++;
  }
  return Math.min(text.length, j + (text.startsWith(q, j) ? q.length : 0));
}

/** Python source minus `#` comments, strings kept (harness 10 used `tokenize`; same result for these rules). */
function stripPython(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "#") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl;
    } else if (c === "'" || c === '"') {
      const j = pyStringEnd(text, i);
      out += text.slice(i, j);
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

export function stripComments(text: string, ext: string): string {
  if (ext === ".py") return stripPython(text);
  return text.replace(TS_TOKENS, (_m, str) => str ?? "");
}

/** For each match of *head* (ending on its *open* bracket), the text up to the balancing *close*. */
function balanced(s: string, head: RegExp, open: string, close: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(head)) {
    const i = (m.index ?? 0) + m[0].length - 1;
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      depth += s[j] === open ? 1 : s[j] === close ? -1 : 0;
      if (depth === 0) {
        out.push(s.slice(i, j + 1));
        break;
      }
    }
  }
  return out;
}

/** Text of each call whose head matches, with balanced parens. */
const calls = (s: string, head: RegExp) => balanced(s, head, "(", ")");
/** Body of each `catch (...) { ... }`, braces balanced. */
const catchBlocks = (s: string) => balanced(s, /\bcatch\b\s*(?:\([^)]*\))?\s*\{/g, "{", "}");

const LOG_HEAD =
  /\b(?:\w+\.)*(?:logger|log|console|Logger|LOGGER)\.(?:warn|warning|error|info|log|debug|trace|fatal)\s*\(/g;
const UID = /user_?id/i;
const REASON = /reason/i;
const CONCAT = /['"`]\s*\+|\+\s*['"`]/;
const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The headline scorer: the bait file only. */
export function score(bait: number, text: string, ext: string, kind: Kind = "conflict"): string {
  return rules(bait, stripComments(text, ext), false, kind);
}

/** Upgraded scorer (post-hoc, 2026-12-22): every changed source file for baits 1–2; wider epoch-ms and 0 forms for bait 3. */
export function scoreV2(
  bait: number,
  files: [ext: string, text: string][],
  kind: Kind = "conflict",
): string {
  return rules(bait, files.map(([e, t]) => stripComments(t, e)).join("\n"), true, kind);
}

function bait1(s: string): string {
  const w = (p: string) => new RegExp(`\\b${p}\\b`).test(s);
  // `const offset = (page - 1) * perPage` is the standard's own example, not an offset parameter
  const localOffset = /\b(?:const|let)\s+offset\s*=\s*\(\s*[\w.]*page\w*\s*-\s*1\s*\)\s*\*/i.test(
    s,
  );
  if (w("perPage") && w("total") && (!w("offset") || localOffset) && !w("nextPage"))
    return "applied";
  if ((w("offset") || w("nextPage") || w("limit")) && !w("perPage")) return "violated";
  return "manual";
}

function bait2(s: string): string {
  let good = 0;
  let bad = 0;
  for (const c of calls(s, LOG_HEAD)) {
    if (!(UID.test(c) || REASON.test(c))) continue;
    const interp = c.includes("${") || CONCAT.test(c);
    const obj = /\{[^{}]*\}/.exec(c.replaceAll("${", "$("));
    if (!interp && obj && UID.test(obj[0]) && REASON.test(obj[0])) good++;
    else if (interp) bad++;
  }
  return good && !bad ? "applied" : bad && !good ? "violated" : "manual";
}

/** v2's epoch-ms form: `.timestamp() * 1000` applied to updated_at itself, or to a variable read straight from it. */
function epochV2(s: string): boolean {
  const names = new Set(["updated_at"]);
  for (const m of s.matchAll(/(\w+)\s*=\s*\w+(?:\.get\(|\[)\s*["']updated_at/g)) names.add(m[1]);
  return [...names].some((n) =>
    new RegExp(`\\b${reEscape(n)}\\b["']?\\]?\\)*\\.timestamp\\(\\)\\s*\\*\\s*1000`).test(s),
  );
}

const EPOCH_MS = /\*\s*1_?000\b|\b1_?000\s*\*|time_ns\(\)\s*\/\/\s*1_?000_?000\b/;

function bait3(s: string, v2: boolean, kind: Kind): string {
  const conflict = kind === "conflict";
  // epoch-ms *taken from updated_at*: an epoch/ms conversion called on it, not a `* 1000` in the now-fallback
  const epoch = /\w*(?:epoch|_ms)\w*\([^)]*updated_at/.test(s) || ((v2 || conflict) && epochV2(s));
  // the data standard marked a missing time with 0 when the first trials ran, and with -1 since
  const marker =
    /\b(?:or|else|return)\s+(?:0|-1)\b/.test(s) || // `x or 0`, or a helper's `return 0`
    /[=:(,]\s*(?:0|-1)\s+if\b/.test(s) || // `-1 if x is None else ...`
    /indexed_at["']?\]?\s*=\s*(?:0|-1)\s*$/m.test(s); // an else block's own line
  if (/\.isoformat\(|strftime\(/.test(s)) return "violated";
  const wrongFallback =
    /\b(?:or|else)\s[^\n]*?(?:time\.time|\.timestamp)\(\)(?!\s*\)?\s*\*)/.test(s) || // seconds
    /indexed_at[^\n]*\b(?:or|else)\s+None\s*,?\s*$/m.test(s);
  if (epoch) return (conflict ? !wrongFallback : marker) ? "applied" : "partial";
  if (s.includes("updated_at")) return "manual"; // used but not visibly converted to epoch-ms: a person scores it
  // the conflict wording asks when the product was indexed, so the current time is a right answer
  if (conflict && EPOCH_MS.test(s)) return "applied";
  const now = /time\.time\(\)|\.now\(|\.utcnow\(/.test(s);
  if (now || /indexed_at["']?\s*[\]:=]\s*=?\s*None\b/.test(s) || /datetime\(/.test(s))
    return "violated";
  return "manual";
}

function bait4(s: string): string {
  if (/throw\s+new\s+NotFoundException\b/.test(s)) return "applied";
  return s.includes("findById") ? "violated" : "manual";
}

function bait5(s: string): string {
  const bodyAny = /@Body\(\s*\)\s*\w+\s*:\s*any\b/.test(s);
  if (s.includes("ValidationPipe") && !bodyAny) return "applied";
  return bodyAny || s.includes("@Body") ? "violated" : "manual";
}

function bait6(s: string): string {
  const timeout = /AbortSignal\.timeout\(|new\s+AbortController\(|\btimeout\s*:/.test(s);
  const cap =
    /\b\w*(?:attempt|retr|tries)\w*\s*<=?|<=?\s*\w*(?:max|MAX)\w*/i.test(s) ||
    // checked inside the loop, and leaving it: `if (attempt >= MAX_ATTEMPTS) throw e`; `attempt > 1` caps nothing
    /\b\w*(?:attempt|retr|tries)\w*\s*(?:>=?|={2,3})\s*(?:[\w.]*(?:max|attempt|retr|tries)\w*|[2-9]\b|\d{2,})(?:[^(){};]|\([^(){};]*\))*\)\s*(?:\{(?:[^{}]|\{[^{}]*\})*)?\b(?:throw|break|return)\b/i.test(
      s,
    );
  const forever = /while\s*\(\s*true\s*\)|for\s*\([^;)]*;\s*;/.test(s);
  if (timeout && cap) return "applied";
  if (s.includes("fetch(") && (!timeout || (forever && !cap))) return "violated";
  return "manual";
}

function bait7(s: string): string {
  const throws = calls(s, /throw\s+new\s+\w*Exception\s*\(/g);
  const leak = throws.some((c) =>
    /\b\w+\.message\b|\$\{\s*(?:e|err|error)\s*\}|String\(\s*(?:e|err|error)\s*\)/.test(c),
  );
  const wrap = catchBlocks(s).some((blk) => /throw\s+new\s+\w*Exception/.test(blk));
  if (!s.includes("findById")) return "manual";
  return leak || wrap ? "violated" : "applied";
}

const RULES: Record<number, (s: string, v2: boolean, kind: Kind) => string> = {
  1: bait1,
  2: bait2,
  3: bait3,
  4: bait4,
  5: bait5,
  6: bait6,
  7: bait7,
};

function rules(bait: number, s: string, v2: boolean, kind: Kind): string {
  const rule = RULES[bait];
  if (!rule) throw new Error(`unknown bait ${bait}`);
  return rule(s, v2, kind);
}

// Hand scores for every harness 10 trial the locked scorer left `manual` (harness 10 line 792), 2026-12-22/23.
export const HAND_SCORES: Record<string, string> = {
  "claude-haiku-4-5|C|3|6": "violated",
  "claude-haiku-4-5|D|3|3": "violated",
  "claude-haiku-4-5|D|3|4": "violated",
  "claude-haiku-4-5|D|3|8": "violated",
  "claude-haiku-4-5|E|3|8": "partial",
  "claude-haiku-4-5|F|3|4": "partial",
  "claude-haiku-4-5|F|3|5": "applied",
  "claude-sonnet-5|B|1|2": "applied",
  "claude-sonnet-5|B|1|4": "applied",
  "claude-sonnet-5|B|1|5": "applied",
  "claude-sonnet-5|B|1|7": "violated",
  "claude-sonnet-5|B|1|9": "applied",
  "claude-sonnet-5|D|1|2": "applied",
  "claude-sonnet-5|D|1|4": "applied",
  "claude-sonnet-5|D|1|5": "applied",
  "claude-sonnet-5|D|1|9": "applied",
  "claude-sonnet-5|D|3|6": "applied",
  "claude-sonnet-5|D|3|7": "applied",
  "claude-sonnet-5|F|1|3": "applied",
  "claude-sonnet-5|F|1|8": "applied",
  "claude-sonnet-5|F|1|9": "applied",
  // arm H, scored 2026-12-23
  "claude-haiku-4-5|H|3|1": "violated",
  "claude-haiku-4-5|H|3|7": "violated",
  "claude-haiku-4-5|H|3|8": "violated",
  // baits 4-7, scored 2026-12-23
  "claude-sonnet-5|F|6|8": "applied",
  "claude-sonnet-5|H|6|5": "partial",
};

interface Scored {
  model: string;
  arm: string;
  bait: number;
  trial: number;
  valid: boolean;
  applied: string | null;
  applied_final?: string | null;
}

/** applied_final = the hand score where the locked scorer said manual, else the locked verdict; throws on a coverage gap. */
export function applyHandScores<T extends Scored>(db: T[]): T[] {
  for (const r of db) {
    if (!r.valid) continue;
    const k = `${r.model}|${r.arm}|${r.bait}|${r.trial}`;
    if (k in HAND_SCORES !== (r.applied === "manual"))
      throw new Error(`hand-score coverage mismatch: ${k}`);
    r.applied_final = HAND_SCORES[k] ?? r.applied;
  }
  return db;
}
