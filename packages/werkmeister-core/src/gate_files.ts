/**
 * The gate's rows, and the checks that read a workspace's own files: stage outputs, decisions,
 * and the result tables of exercise.md and review.md.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { dotDir } from "./config.js";
import { openDecisions } from "./notes.js";
import { prFileDir } from "./pr_state.js";

/**
 * One row of a PR file's gate.
 *
 * @example
 * ```ts
 * import { type GateCheck, gatePrs } from "werkmeister-core/sdk";
 *
 * const { gates = [] } = await gatePrs("/path/to/workspace");
 * const failed: GateCheck[] = gates.flatMap((g) => g.checks).filter((c) => !c.ok);
 * ```
 */
export interface GateCheck {
  /** The row's name, e.g. `acceptance`, or `test <service>` for a service's tests. */
  name: string;
  /** False when the row failed. */
  ok: boolean;
  /** What the row found, for a person to read. */
  detail: string;
  // SW-668, SW-1606
  /** Failed only for want of capacity or Docker, or for a container that lack never brought up. */
  retry?: true;
}
export interface GateResult {
  ok: boolean;
  checks: GateCheck[];
  /** Failed, and every failure is a capacity wait or Docker's: rerun, not a FAIL of the change (SW-668). */
  retry?: true;
  /** Docker dropped or was unreachable under a row or a start (SW-1606). */
  dockerDropped?: true;
  /** Set when the budget didn't hold the services together, so they ran in turns: the containers stopped between (SW-1640). */
  inTurns?: string[];
  /** `none` when the release check ran and found nothing to bump: the merge ships without a tag (SW-193). */
  release?: "none";
}

const PASS_CELL = /\|\s*PASS\s*\|/;
const FAIL_CELL = /\|\s*FAIL\s*\|/;

const CELL_FORMAT =
  "each row needs a result cell that is exactly `PASS` or `FAIL`, evidence in its own column: `| criterion | PASS | evidence |`";

export const cellsOf = (row: string): string[] =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());

export interface TableRow {
  cell: string;
  row: string;
  /** The nearest markdown heading above the row, or "" (SW-390). */
  heading: string;
}

const HEADING = /^#{1,6}\s/;

const CODE_SPAN = /(`+)[^\n]*?\1/g;

/** A code fence's line. A backtick one holds no other backtick: with one it is inline code. */
const FENCE = /^(`{3,}(?!.*`)|~{3,})(.*)$/;

/** Given a text's trimmed lines in order: whether each is a code fence's line or inside one. */
function fenceReader(): (line: string) => boolean {
  let open = "";
  return (line) => {
    const mark = FENCE.exec(line);
    if (!open) open = mark?.[1] ?? "";
    else if (mark && !mark[2] && mark[1].startsWith(open)) {
      open = "";
      return true;
    }
    return open !== "";
  };
}

/** *text*'s headings and table lines, all else blank: a cell quoted in prose or a fence is no result (SW-1512). */
function tableLines(text: string): string {
  const fenced = fenceReader();
  let table = false;
  const lines = text.split("\n").map((l) => l.trim());
  const separator = (l = "") => /^[\s:|-]+$/.test(l) && l.includes("-") && l.includes("|");
  return lines
    .map((line, i) => {
      if (fenced(line)) {
        table = false;
        return "";
      }
      // A table runs from the line above its `---|---` to a blank line or another block.
      if (!line || HEADING.test(line) || /^([-*+>]|\d+[.)])\s/.test(line)) table = false;
      else if (line.includes("|") && separator(lines[i + 1])) table = true;
      // Markdown needs no outer pipes; what reads the rows does.
      if (table && line.includes("|"))
        return `${line.startsWith("|") ? "" : "| "}${line}${line.endsWith("|") ? "" : " |"}`;
      return HEADING.test(line) || line.startsWith("|") ? line : "";
    })
    .join("\n");
}

/** The result cell of every row in a table whose header names a `result` column (SW-247). */
function resultCells(text: string): TableRow[] {
  const lines = text.split("\n").map((l) => l.trim());
  const rows: TableRow[] = [];
  let heading = "";
  for (let i = 0; i + 1 < lines.length; i++) {
    if (HEADING.test(lines[i])) heading = lines[i];
    if (!lines[i].startsWith("|") || !/^\|[\s:|-]+\|$/.test(lines[i + 1])) continue;
    const col = cellsOf(lines[i]).findIndex((c) => c.toLowerCase() === "result");
    for (i += 2; lines[i]?.startsWith("|"); i++)
      if (col >= 0) rows.push({ cell: cellsOf(lines[i])[col] ?? "", row: lines[i], heading });
  }
  return rows;
}

/** The first line with a `| FAIL |` cell, in any table, and its heading. */
function failCellRow(text: string): TableRow | null {
  let heading = "";
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (HEADING.test(line)) heading = line;
    else if (FAIL_CELL.test(line.replace(CODE_SPAN, "")))
      return { cell: "FAIL", row: line, heading };
  }
  return null;
}

/** Where a row is, so the first failed run names the table to fix (SW-390). */
const rowAt = (r: TableRow) => `${r.heading ? ` under "${r.heading}"` : ""}: ${r.row}`;

/** With *manual*, a `MANUAL` result (a criterion only the reviewer can check, SW-155) passes and is collected there. */
export function passTable(text: string, manual?: TableRow[]): string | null {
  const tables = tableLines(text);
  const results = resultCells(tables);
  const fail = failCellRow(tables) ?? results.find((r) => r.cell.startsWith("FAIL"));
  if (fail) return `has a FAIL row${rowAt(fail)}`;
  if (manual) manual.push(...results.filter((r) => r.cell === "MANUAL"));
  const other = results.find((r) => r.cell !== "PASS" && !(manual && r.cell === "MANUAL"));
  if (other !== undefined)
    return `has a result \`${other.cell}\` that is neither PASS nor FAIL${rowAt(other)} — ${CELL_FORMAT}`;
  if (!PASS_CELL.test(tables.replace(CODE_SPAN, ""))) return `has no PASS row — ${CELL_FORMAT}`;
  return null;
}

/** exercise.md without its `Baseline…` sections: the bug as recorded before the fix, not a result (SW-941). */
export function dropBaseline(text: string): string {
  let level = 0; // the open Baseline heading's level; a heading as high or higher closes it
  const fenced = fenceReader(); // a `# baseline` shell comment in a code block is no heading
  return text
    .split("\n")
    .filter((line) => {
      const h = fenced(line.trim()) ? null : /^(#{1,6})\s+(.*)/.exec(line.trim());
      if (h && level && h[1].length <= level) level = 0;
      if (h && !level && /^baseline\b/i.test(h[2])) level = h[1].length;
      return !level;
    })
    .join("\n");
}

export function stagesCheck(ws: string): GateCheck {
  const prDir = prFileDir(ws);
  if (!fs.existsSync(path.join(ws, "stages"))) {
    const open = openDecisions(ws).map((n) => path.basename(n.path));
    return {
      name: "stages",
      ok: open.length === 0,
      detail: open.length ? `open decision notes: ${open.join(", ")}` : "no open decisions",
    };
  }
  const own = prDir ? path.basename(path.dirname(prDir)) : "";
  // Stage folders only: a Finder `.DS_Store` or other loose entry is no stage (SW-1347).
  const empty = fs
    .readdirSync(path.join(ws, "stages"), { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort()
    .filter((d) => d < own)
    .filter((d) => {
      try {
        return !fs
          .readdirSync(path.join(ws, "stages", d, "output"))
          .some((f) => !f.startsWith("."));
      } catch {
        return true;
      }
    });
  return {
    name: "stages",
    ok: empty.length === 0,
    detail: empty.length ? `no output yet: ${empty.join(", ")}` : "every earlier stage has output",
  };
}

const ISSUE_KEY = /\b[A-Z][A-Z0-9]+-\d+\b|#\d+\b|\/issues\/\d+/;

/** `Options:`, or a few words ending in `options:` (SW-1550); those need the colon, or a wrapped sentence matches. */
const OPTIONS_HEAD = /^\s*(\*\*)?(options:?(\*\*)?:?|([\w']+ ){1,3}options(:(\*\*)?|\*\*:))\s*$/i;

/** SW-490: a decided question that defers work to a follow-up must name its issue, or nobody files it. */
export function followUpsCheck(ws: string): GateCheck | null {
  const stages = path.join(ws, "stages");
  if (!fs.existsSync(stages)) return null;
  const unnamed: string[] = [];
  for (const d of fs.readdirSync(stages).sort()) {
    const p = path.join(stages, d, "output", "decisions.md");
    if (!fs.existsSync(p)) continue;
    let heading = "";
    let body: string[] = [];
    let alternatives: string[] = [];
    let optionLines: string[] = [];
    const flush = () => {
      // The option the answer names ("option B") still speaks for it.
      const chosen = /\boption ([A-Z])\b/i.exec(body.join("\n"))?.[1];
      const picked = chosen
        ? optionLines.filter((l) =>
            new RegExp(`^\\s*(?:[-*+]|\\d+[.)])\\s+\\**${chosen}\\b`, "i").test(l),
          )
        : [];
      if (/\b(alternative|other option)\b/i.test(body.join("\n"))) picked.push(...alternatives);
      const text = [...body, ...picked].join("\n");
      if (
        /status:\s*decided/i.test(text) &&
        /follow-?ups?\b/i.test(text) &&
        !/\bno follow-?ups?\b/i.test(text) &&
        // "PR file" and "snapshot file" are everywhere in these notes: only a filing or deferring verb counts.
        /\b(filed?\s+(a|an|as|it|them)|defer(red)?)\b/i.test(text) &&
        !ISSUE_KEY.test(`${heading}\n${text}`)
      )
        unnamed.push(`${d}: ${heading || "(no heading)"}`);
    };
    // SW-1192: an `Options:` list holds every option, chosen or not; only the decided answer promises.
    let options = false;
    // Inside an `Alternative:` or `Other option:` paragraph: an option nobody chose (SW-1540, SW-1694).
    let alternative = false;
    for (const line of fs.readFileSync(p, "utf8").split("\n")) {
      if (!line.trim() || HEADING.test(line.trim())) alternative = false;
      else if (/^\s*([-*+]\s+)?(\*\*)?(alternative|other option)s?(\*\*)?:/i.test(line))
        alternative = true;
      // The decision itself, right below: it ends the paragraph and speaks for the answer.
      else if (alternative && DECISION_LINE.test(line)) alternative = options = false;
      if (alternative) {
        options = true;
        alternatives.push(line);
        optionLines.push(line); // a lettered option in the same list can still be the chosen one
        continue;
      }
      if (HEADING.test(line.trim())) {
        flush();
        heading = line.trim();
        body = [];
        alternatives = [];
        optionLines = [];
        options = false;
      } else if (OPTIONS_HEAD.test(line)) options = true;
      else if (options && (!line.trim() || /^\s+\S|^\s*([-*+]|\d+[.)])\s/.test(line)))
        optionLines.push(line);
      else {
        options = false;
        body.push(line);
      }
    }
    flush();
  }
  return {
    name: "follow-ups",
    ok: unnamed.length === 0,
    detail: unnamed.length
      ? `decisions.md promises a follow-up with no issue key: ${unnamed.join("; ")} — file it (\`werkmeister issue create\`) and write its key there`
      : "every promised follow-up names its issue",
  };
}

/** `Decided:`, also with a note before the colon: `**Decided (approved in chat 2026-12-26):**`. */
const DECISION_LINE =
  /^\s*([-*+]\s+)?(\*\*)?(status|decided|decision|answer|chosen)(\*\*)?(\s*\([^)]*\))?(\*\*)?:/i;

export function exerciseFile(ws: string): string | null {
  if (!fs.existsSync(path.join(ws, "stages"))) {
    const p = path.join(dotDir(ws), "notes", "exercise.md");
    return fs.existsSync(p) ? p : null;
  }
  // `verify.md` is the name before decision 11.
  return stageOutput(ws, ["exercise.md", "verify.md"]);
}

/** The first stage output named one of *names* (tried in order), in stage order. */
export function stageOutput(ws: string, names: string[]): string | null {
  for (const name of names) {
    for (const d of fs.readdirSync(path.join(ws, "stages")).sort()) {
      const p = path.join(ws, "stages", d, "output", name);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

/** A workspace opts in to the review check when init wrote the SW-388 review step into a stage contract. */
export function reviewRequired(ws: string): boolean {
  const stages = path.join(ws, "stages");
  if (!fs.existsSync(stages)) return false;
  return fs.readdirSync(stages).some((d) => {
    try {
      return fs.readFileSync(path.join(stages, d, "CONTEXT.md"), "utf8").includes("review.md");
    } catch {
      return false;
    }
  });
}

/** SW-1309: a workspace folder with no .git of its own has no record branch, so pr open can commit nothing. A row only when it fails. */
export function recordRepoCheck(ws: string): GateCheck | null {
  return fs.existsSync(path.join(ws, ".git"))
    ? null
    : {
        name: "record",
        ok: false,
        detail: `${ws} is not a git repository, so the run's record has no branch: it was made with no workspace repo clone. Copy its stage outputs somewhere safe; a new workspace (after \`werkmeister machine setup\`) gets a record branch`,
      };
}
