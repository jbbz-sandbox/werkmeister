/**
 * Decision-note → standards-tree graduation
 * (docs/jit-context-system.md §3.2).
 *
 * Pure mechanics: scaffold placeholder content and wire the structural links a
 * domain's STANDARD.md needs. No prose judgment (that's `w9r-author`, a skill)
 * and no interactive prompting (that's the CLI layer in `commands/notes`).
 *
 * Graduation straddles two repos — the scaffold lands in the standards tree,
 * the note lives in the workspace — and nothing makes those one transaction.
 * So it doesn't pretend to be one: the note is marked `graduating` and only
 * becomes `graduated` once the scaffold is actually tracked (see
 * `reconcileGraduating`).
 */

import * as fs from "node:fs";
import * as path from "node:path";

import * as YAML from "yaml";

import { dotDir } from "./config.js";
import { SandboxError, WorkspaceError } from "./errors.js";
import { standardsDirPath } from "./global_config.js";
import { type Note, openDecisions } from "./notes.js";
import { run } from "./proc.js";
import { fnmatch, loadStandardsModules } from "./standards.js";
import {
  discardStandardsEdit,
  openStandardsEdit,
  publishStandardsEdit,
  standardsEditBlocker,
  standardsEditBranch,
  standardsEditDirty,
} from "./standards_pr.js";
import type { DecisionSource } from "./strategies/types.js";

const _GIT_TIMEOUT = 5; // seconds; this can run from a SessionStart path

const MERGED_AT = ["--json", "mergedAt", "--jq", ".mergedAt"];

export const KINDS: readonly string[] = ["rule", "example", "anti-pattern"];

const _GOING_DEEPER_HEADER = "## Going deeper\n| When you're doing | Read |\n|---|---|\n";

/**
 * What {@link graduateNote} throws when a precondition fails: the note is not an open
 * decision, the kind or module is unknown, or the standards folder can't be written. A
 * {@link SandboxError} with code `GRADUATION`.
 *
 * @example
 * ```ts
 * import { GraduationError, graduateNote, listNotes } from "werkmeister-core/sdk";
 *
 * const ws = "/work/my-workspace";
 * for (const note of listNotes(ws).filter((n) => n.type === "decision")) {
 *   try {
 *     graduateNote(ws, note, { domain: "testing", kind: "rule" });
 *   } catch (e) {
 *     if (e instanceof GraduationError) console.warn(`skipped ${note.slug}: ${e.message}`);
 *     else throw e;
 *   }
 * }
 * ```
 */
export class GraduationError extends SandboxError {
  /** @param message - What went wrong, for a person to read. */
  constructor(message: string) {
    super(message, "GRADUATION");
    this.name = "GraduationError";
  }
}

/**
 * Refuse to graduate into a tree this machine can only read.
 *
 * `overrides.standards_dir` can point at a shared clone, a packaged tree, or
 * someone else's repo, and graduation writes *into* it. Checked as a
 * precondition rather than left to the write itself: `werkmeister feature down` reports a
 * GraduationError but swallows anything else so teardown is never blocked, so
 * an EACCES escaping from writeFileSync would present as a graduation that
 * quietly did nothing.
 *
 * Probes *target* when it exists and its parent otherwise — an in-place rewrite
 * needs the file writable, a new reference needs the directory that will hold
 * it. Checking the tree root instead would refuse rewrites that would succeed.
 */
function requireWritable(target: string, standardsDir: string): void {
  try {
    fs.accessSync(fs.existsSync(target) ? target : path.dirname(target), fs.constants.W_OK);
  } catch {
    throw new GraduationError(
      `cannot write ${target} — graduation scaffolds into the standards tree ` +
        `(${standardsDir}), so \`overrides.standards_dir\` must name one you can write`,
    );
  }
}

/**
 * Insert *line* as the last content line of the `marker` (`"## X"`) section,
 * right before the next `## ` heading or EOF.
 *
 * If the section doesn't exist: append a new section with *headerIfMissing*
 * first (used for `## Going deeper`, which the content model says is added
 * "when they have references" — i.e. lazily, by this function). If
 * *headerIfMissing* is null, the section is required to already exist
 * (`## Rules`/`## Don't` on an eligible domain always do) and its absence
 * throws.
 */
function insertAtSectionEnd(
  body: string,
  marker: string,
  line: string,
  headerIfMissing: string | null = null,
): string {
  if (!body.includes(marker)) {
    if (headerIfMissing === null) {
      throw new GraduationError(`STANDARD.md has no '${marker}' section`);
    }
    return body.replace(/\n+$/, "") + "\n\n" + headerIfMissing + line + "\n";
  }
  const idx = body.indexOf(marker);
  const rest = body.slice(idx);
  const nextRel = rest.indexOf("\n## ", 1);
  const boundary = nextRel !== -1 ? idx + nextRel : body.length;
  const head = body.slice(0, boundary).replace(/\n+$/, "");
  const tail = body.slice(boundary).replace(/^\n+/, "");
  const sep = tail ? "\n\n" : "\n";
  return `${head}\n${line}${sep}${tail}`;
}

/**
 * Domains already in the Rules/Don't/Going-deeper shape (docs/jit-context-system.md §3.2).
 *
 * Computed from the content shape, not a fixed list: a domain is eligible
 * once its STANDARD.md carries both `## Rules` and `## Don't`. Today that's
 * service/auth/config/observability/testing (the pain-driven domains from the
 * 2026-07-17 service-merge work); comments/data/ui were directory-migrated
 * with content unchanged and don't carry the shape yet.
 */
export function eligibleDomains(modules: Record<string, Record<string, any>>): string[] {
  const result: string[] = [];
  for (const [domain, meta] of Object.entries(modules)) {
    const body = fs.readFileSync(meta["path"], "utf8");
    if (body.includes("## Rules") && body.includes("## Don't")) {
      result.push(domain);
    }
  }
  return result.sort();
}

/**
 * Match a decision note's `refs` (file paths or free-text domain mentions —
 * w9r-review's capture template doesn't guarantee domain keys) against each
 * candidate domain's `applies_to` glob list, or the domain key itself.
 */
export function matchDomainsForRefs(
  refs: string[],
  modules: Record<string, Record<string, any>>,
  candidates?: string[] | null,
): string[] {
  const pool = candidates !== undefined && candidates !== null ? candidates : Object.keys(modules);
  const matched = new Set<string>();
  for (const ref of refs) {
    for (const domain of pool) {
      if (ref === domain) {
        matched.add(domain);
        continue;
      }
      for (const pattern of modules[domain]["applies_to"] ?? []) {
        if (fnmatch(ref, pattern)) {
          matched.add(domain);
          break;
        }
      }
    }
  }
  return [...matched].sort();
}

/**
 * The frontmatter's text (undefined when it is empty), then all after its closing `---`: the first one that starts a
 * line, not one in a value or a comment (SW-1774). parsePrFile reads by it too, so a write keeps what it reads.
 */
export const FRONTMATTER = /^---[ \t]*\r?\n(?:|([\s\S]*?)\r?\n)---([\s\S]*)$/;

/** Rewrite frontmatter fields on a note file; body is preserved exactly. Also used for PR files (pr_lifecycle.ts). */
export function updateNoteStatus(
  notePath: string,
  fields: Record<string, string | undefined>,
): void {
  const text = fs.readFileSync(notePath, "utf8");
  const m = FRONTMATTER.exec(text);
  if (!m) throw new WorkspaceError(`${notePath}: no frontmatter between --- lines to write to`);
  const [, fmText = "", rest] = m;
  const frontmatter: Record<string, any> = YAML.parse(fmText) ?? {};
  Object.assign(frontmatter, fields);
  const newFm = YAML.stringify(frontmatter);
  fs.writeFileSync(notePath, `---\n${newFm}---${rest}`);
}

/** jit's decisions: `.werkmeister/notes/` decision notes, state in each note's frontmatter. */
export const noteDecisions: DecisionSource = {
  open: (workspaceRoot) => openDecisions(workspaceRoot),
  mark: (_workspaceRoot, note, fields) => updateNoteStatus(note.path, fields),
  cite: (workspaceRoot, note) =>
    `note ${String(note.number).padStart(3, "0")}, see ` +
    `${path.basename(dotDir(workspaceRoot))}/notes/${path.basename(note.path)}`,
};

/**
 * Close out `graduating` notes whose scaffold has actually landed.
 *
 * "Landed" means git tracks the file in the standards tree — staged or
 * committed, not merely written. That is the cheapest signal that the second,
 * human half of the graduation happened, and it is the one that distinguishes
 * "scaffold sitting untracked in someone's working copy" from "this rule is
 * real now".
 *
 * A graduation by PR has landed when the PR is merged: a `rule` goes into a file
 * git already tracks, which says nothing (SW-1516).
 *
 * Returns the notes it closed. Silent and best-effort: a standards tree that is
 * not a git checkout leaves every note `graduating`, which is the honest answer
 * — nothing can confirm the rule landed, so nothing claims it did.
 */
export function reconcileGraduating(
  workspaceRoot: string,
  standardsDir?: string | null,
  decisions: DecisionSource = noteDecisions,
): Note[] {
  const pending = decisions
    .open(workspaceRoot)
    .filter((n) => n.frontmatter["status"] === "graduating" && n.frontmatter["graduated_to"]);
  // The common case is no pending graduation; don't spawn git to learn that.
  if (!pending.length) {
    return [];
  }
  const dir = standardsDir ?? standardsDirPath();
  const closed: Note[] = [];
  /** Its trimmed stdout, or null when it failed. */
  const ask = (...cmd: string[]): string | null => {
    try {
      const res = run(cmd, { capture: true, timeout: _GIT_TIMEOUT, cwd: dir });
      return res.status === 0 ? res.stdout.trim() : null;
    } catch {
      return null;
    }
  };
  // One call for all notes: they share the branch. Named here, never read from a note, which can hold any PR's URL.
  const merged =
    pending.some((n) => n.frontmatter["pr_since"]) && !standardsEditBlocker(workspaceRoot)
      ? ask("gh", "pr", "view", standardsEditBranch(workspaceRoot), ...MERGED_AT)
      : null;
  for (const note of pending) {
    const rel = String(note.frontmatter["graduated_to"]);
    const since = note.frontmatter["pr_since"];
    // A PR merged before the graduation is an earlier one of the same branch.
    const landed = since
      ? Date.parse(merged ?? "") > Date.parse(String(since))
      : ask("git", "ls-files", "--error-unmatch", rel) !== null;
    if (landed) {
      decisions.mark(workspaceRoot, note, { status: "graduated" });
      closed.push(note);
    }
  }
  return closed;
}

/**
 * Where {@link graduateNote} writes a decision into the coding standards, and
 * in what form.
 *
 * @example
 * ```ts
 * import { graduateNote, type GraduateNoteOptions, parseNote } from "werkmeister-core/sdk";
 *
 * const opts: GraduateNoteOptions = {
 *   domain: "testing",
 *   kind: "anti-pattern",
 *   slug: "sleep-in-tests",
 * };
 * const note = parseNote("/work/my-workspace/.werkmeister/notes/004-decision-no-sleeps.md");
 * if (note) graduateNote("/work/my-workspace", note, opts);
 * ```
 */
export interface GraduateNoteOptions {
  /** The standards module to write into, by name. It must exist and have `## Rules`, `## Don't` and `## Going deeper` sections. */
  domain: string;
  /** `"rule"` adds a bullet to the module's Rules; `"example"` or `"anti-pattern"` writes a new file in its `references/` folder. */
  kind: string;
  /** The new references file's name, without `.md`. Defaults to the note's slug. */
  slug?: string | null;
  /** The standards folder to write into. Defaults to the one in the werkmeister config. */
  standardsDir?: string | null;
  /** Where the note's new status is recorded. Defaults to the note file's own frontmatter; most callers leave it out. */
  decisions?: DecisionSource;
}

/**
 * Turns a decision note into a starting point in the coding standards: a
 * placeholder bullet in a module's Rules, or a new example or anti-pattern
 * file linked from the module. The placeholders are marked `TODO(graduate)`
 * for a person to fill in. Runs in-process and writes files; it never prompts.
 *
 * The note is marked `graduating`, not `graduated`: the standards folder is
 * its own git repo, and the note counts as graduated only once the new file is
 * committed there.
 *
 * @param workspaceRoot - The workspace folder the note belongs to.
 * @param note - The decision note, as {@link parseNote} or {@link listNotes} returns it.
 * @param options - Where to write and in what form; see {@link GraduateNoteOptions}.
 * @returns The paths written: `standard_path` (the module's `STANDARD.md`),
 *   `scaffold_path` (the file that got the placeholder), `note_path`, and
 *   `graduated_to` (the scaffold's path inside the standards folder).
 * @throws `GraduationError` (a {@link SandboxError} with code `GRADUATION`)
 *   when the note is not an open decision, `kind` is unknown, `slug` is not a plain file name, the module does
 *   not exist or lacks those sections, the standards folder is not writable,
 *   or the references file already exists.
 *
 * @example
 * ```ts
 * import { graduateNote, listNotes } from "werkmeister-core/sdk";
 *
 * const ws = "/work/my-workspace";
 * const decision = listNotes(ws).find((n) => n.type === "decision");
 * if (decision)
 *   console.log(graduateNote(ws, decision, { domain: "testing", kind: "rule" }).scaffold_path);
 * ```
 */
export function graduateNote(
  workspaceRoot: string,
  note: Note,
  {
    domain,
    kind,
    slug = null,
    standardsDir = null,
    decisions = noteDecisions,
  }: GraduateNoteOptions,
): Record<string, any> {
  if (note["type"] !== "decision") {
    throw new GraduationError(`note ${path.basename(note["path"])} is not a decision note`);
  }
  const status = note["frontmatter"]["status"];
  if (status === "graduated" || status === "superseded") {
    throw new GraduationError(`note ${path.basename(note["path"])} is already ${status}`);
  }
  if (!KINDS.includes(kind)) {
    throw new GraduationError(
      `unknown kind '${kind}' (expected one of ('rule', 'example', 'anti-pattern'))`,
    );
  }
  // It becomes a file name, so a `/` in it could write outside the standards folder (SW-1629).
  if (slug && !/^[\w.-]+$/.test(slug)) {
    throw new GraduationError(`slug '${slug}': only letters, digits, _ . and -`);
  }

  if (standardsDir === undefined || standardsDir === null) {
    standardsDir = standardsDirPath();
  }
  const modules = loadStandardsModules(standardsDir);
  if (!(domain in modules)) {
    throw new GraduationError(`no \`${domain}\` module in the standards tree`);
  }
  if (!eligibleDomains(modules).includes(domain)) {
    throw new GraduationError(
      `'${domain}' hasn't been migrated to the Rules/Don't/Going-deeper ` +
        `shape yet — that's separate content work, not this pipeline's job`,
    );
  }

  const meta = modules[domain];
  const standardPath = meta["path"] as string;
  let body = fs.readFileSync(standardPath, "utf8");

  const resolvedSlug = slug || note["slug"];
  const marker = `<!-- TODO(graduate): fill from ${decisions.cite(workspaceRoot, note)} -->`;

  let scaffoldPath: string;
  if (kind === "rule") {
    requireWritable(standardPath, standardsDir);
    const bullet = `- **TODO(graduate)** — ${marker}`;
    body = insertAtSectionEnd(body, "## Rules", bullet);
    fs.writeFileSync(standardPath, body);
    scaffoldPath = standardPath;
  } else {
    const prefix = kind === "anti-pattern" ? "ap-" : "";
    const filename = `${prefix}${resolvedSlug}.md`;
    const refsDir = path.join(path.dirname(standardPath), "references");
    requireWritable(refsDir, standardsDir);
    fs.mkdirSync(refsDir, { recursive: true });
    scaffoldPath = path.join(refsDir, filename);
    if (fs.existsSync(scaffoldPath)) {
      throw new GraduationError(`${scaffoldPath} already exists`);
    }

    if (kind === "example") {
      fs.writeFileSync(
        scaffoldPath,
        "---\n" +
          "kind: example\n" +
          "canonical: TODO\n" +
          "---\n\n" +
          "# TODO: title\n\n" +
          "## The load-bearing part\n\n" +
          `${marker}\n`,
      );
    } else {
      // anti-pattern
      fs.writeFileSync(
        scaffoldPath,
        "---\n" +
          "kind: anti-pattern\n" +
          "---\n\n" +
          "# TODO: title\n\n" +
          "## What it looks like\n\n" +
          `${marker}\n\n` +
          "## Why it's wrong\n\n" +
          `${marker}\n\n` +
          "## The fix\n\n" +
          `${marker}\n`,
      );
      const dontBullet = `- Don't TODO(graduate) — [references/${filename}](references/${filename})`;
      body = insertAtSectionEnd(body, "## Don't", dontBullet);
    }

    const row = `| TODO(graduate) | [references/${filename}](references/${filename}) |`;
    body = insertAtSectionEnd(body, "## Going deeper", row, _GOING_DEEPER_HEADER);
    fs.writeFileSync(standardPath, body);
  }

  // `graduating`, not `graduated`: the scaffold is written but uncommitted, and
  // since the standards tree is its own repo that commit is a separate act in a
  // separate place. Claiming the note is done here is how a graduation
  // half-lands — scaffold on disk, note closed, nothing ever pushed.
  // `reconcileGraduating` closes it for real once the file is tracked; until
  // then the note keeps surfacing as an open decision, which is the point.
  const graduatedTo = path.relative(standardsDir, scaffoldPath);
  decisions.mark(workspaceRoot, note, { status: "graduating", graduated_to: graduatedTo });

  return {
    standard_path: standardPath,
    scaffold_path: scaffoldPath,
    note_path: note["path"],
    graduated_to: graduatedTo,
  };
}

/**
 * {@link graduateNote} by pull request: writes the placeholder in a git worktree of the
 * standards repo inside the workspace, pushes it on a branch named after the workspace and opens a
 * draft PR (or adds to the open one). The checkout your werkmeister config names is never
 * edited. A standards folder with no `origin` remote has nowhere to open a PR, so it is
 * written in place, as {@link graduateNote} does. Runs `git` and `gh`.
 *
 * @param workspaceRoot - The workspace folder the note belongs to.
 * @param note - The decision note, as {@link parseNote} or {@link listNotes} returns it.
 * @param options - Where to write and in what form; see {@link GraduateNoteOptions}.
 * @returns What {@link graduateNote} returns, plus `pr_url`: the PR's address, or null when
 *   the folder was written in place. With a PR, the worktree the paths are in is removed;
 *   `werkmeister standards edit` opens it again at the same place.
 * @throws `GraduationError` as {@link graduateNote} does, and when the workspace has an
 *   unpublished standards edit, or a fetch, push or `gh` call fails. After a failed push or
 *   PR the worktree is kept and the message says how to finish.
 *
 * @example
 * ```ts
 * import { graduateNoteByPr, listNotes } from "werkmeister-core/sdk";
 *
 * const ws = "/work/my-workspace";
 * const decision = listNotes(ws).find((n) => n.type === "decision");
 * if (decision) {
 *   const { pr_url } = await graduateNoteByPr(ws, decision, { domain: "testing", kind: "rule" });
 *   console.log(pr_url ?? "written in place; commit it by hand");
 * }
 * ```
 */
export async function graduateNoteByPr(
  workspaceRoot: string,
  note: Note,
  options: Omit<GraduateNoteOptions, "standardsDir">,
): Promise<Record<string, any>> {
  try {
    const edit = await openStandardsEdit(workspaceRoot);
    if (!edit) return { ...graduateNote(workspaceRoot, note, options), pr_url: null };
    // Its changes would go out under this note's title.
    if (!edit.opened && (await standardsEditDirty(edit)))
      throw new GraduationError(
        `${edit.dir} has uncommitted changes. Publish them first with \`werkmeister standards pr --title "<title>"\``,
      );
    let result: Record<string, any>;
    try {
      result = graduateNote(workspaceRoot, note, { ...options, standardsDir: edit.tree });
    } catch (e) {
      if (edit.opened) await discardStandardsEdit(edit);
      throw e;
    }
    const decisions = options.decisions ?? noteDecisions;
    // Before publishing: a failed publish is finished by `standards pr`, which knows no note.
    decisions.mark(workspaceRoot, note, { pr_since: new Date().toISOString() });
    const cite = decisions.cite(workspaceRoot, note);
    const { url } = await publishStandardsEdit(workspaceRoot, {
      title: `Graduate ${options.slug || note["slug"]} into ${options.domain}`,
      body: `A ${options.kind} scaffolded from ${cite} in workspace ${path.basename(workspaceRoot)}. A draft until its TODO(graduate) placeholders are filled in.`,
    });
    return { ...result, pr_url: url };
  } catch (e) {
    if (e instanceof GraduationError) throw e;
    throw new GraduationError(e instanceof Error ? e.message : String(e));
  }
}
