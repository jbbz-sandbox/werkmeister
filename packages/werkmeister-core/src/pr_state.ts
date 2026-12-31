/**
 * A workspace's PR files and where its life stands, read from local files and git alone.
 * Split from pr_lifecycle.ts so sandbox.ts can read them without importing pr_lifecycle.ts,
 * which imports sandbox.ts (SW-411); pr_lifecycle.ts re-exports the public names.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import YAML from "yaml";

import { dotDir, getReposRoot, workspacesRoot } from "./config.js";
import { WorkspaceError } from "./errors.js";
import { updateNoteStatus } from "./graduate.js";
import { warn } from "./reporter.js";
import { standardsEditBlocker } from "./standards_pr.js";
import { childEnv, toolBin } from "./tool_bins.js";
import { repoDir } from "./workspace_layout.js";

/**
 * Where a workspace stands, from first commit to close-out, as
 * {@link lifecycleOf} reads it from the workspace's PR files:
 *
 * - `working`: no PR file yet, or one still in draft.
 * - `ready`: every PR file is approved, so its PRs can be opened.
 * - `pr-open`: at least one PR is open on GitHub.
 * - `merged`: every PR has merged (or been closed) but not all are released.
 * - `shipped`: every PR is released, closed or abandoned.
 * - `closed-out`: the workspace has been closed out.
 * - `abandoned`: every PR was abandoned.
 *
 * @example
 * ```ts
 * import { type Lifecycle, lifecycleOf, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const state: Lifecycle = lifecycleOf(await resolveWorkspaceDir("my-workspace")).state;
 * if (state === "shipped") console.log("Ready to close out");
 * ```
 */
export type Lifecycle =
  | "working"
  | "ready"
  | "pr-open"
  | "merged"
  | "shipped"
  | "closed-out"
  | "abandoned";

export const SETTLED = new Set(["shipped", "closed", "abandoned"]);
export const PAST_MERGE = new Set(["merged", "shipped", "closed", "abandoned"]);

export interface PrFile {
  path: string;
  /** The code worktree's directory name — also its key in the registry `repos:`. */
  dir: string;
  /** The file's own name: `werkmeister` for `pr-werkmeister.md`, `werkmeister-why-page` for a follow-up (SW-103). */
  stem: string;
  fm: Record<string, unknown>;
  title: string;
  body: string;
}

export type Run = (
  bin: string,
  args: string[],
  cwd?: string,
  env?: Record<string, string>,
  // A gate test row passes its own limit plus a margin, so its in-container `timeout` fires first (SW-1338).
  timeoutMs?: number,
) => Promise<{ stdout: string; stderr: string; code: number }>;

// Test suites outlast runCapture's 120 s timeout, which is sized for `claude -p`.
export const execRun: Run = (bin, args, cwd, env, timeoutMs = 30 * 60_000) =>
  new Promise((resolve) => {
    execFile(
      toolBin(bin),
      args,
      { cwd, env: { ...childEnv(), ...env }, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        resolve({
          stdout: String(stdout),
          stderr: String(stderr) || (err && code === 1 ? err.message : ""),
          code,
        });
      },
    );
  });

/**
 * Where PR files live: the propose stage's output (ICM), else `.werkmeister/notes`
 * (JIT). `_ship` is the stage name before decision 11. A template with neither
 * (spike) keeps them in its last stage's output (SW-83); null only when
 * `stages/` holds no stage.
 */
export function prFileDir(ws: string): string | null {
  let names: string[];
  try {
    names = fs
      .readdirSync(path.join(ws, "stages"))
      .filter((n) => /^\d+_/.test(n))
      .sort();
  } catch {
    return path.join(dotDir(ws), "notes");
  }
  const dir =
    names.find((n) => /^\d+_propose$/.test(n)) ??
    names.find((n) => /^\d+_ship$/.test(n)) ??
    names.at(-1);
  return dir ? path.join(ws, "stages", dir, "output") : null;
}

export function parsePrFile(p: string): PrFile {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(fs.readFileSync(p, "utf8"));
  let fm: unknown = null;
  let yamlError = "";
  try {
    fm = m ? YAML.parse(m[1]) : null;
  } catch (e) {
    yamlError = ` YAML error: ${(e as Error).message}\nQuote values that contain a colon, e.g. skip_release: "no release entry: docs only".`;
  }
  if (!m || typeof fm !== "object" || fm === null || Array.isArray(fm)) {
    throw new WorkspaceError(
      `${p}: PR file needs YAML frontmatter between --- lines (see pr-rules.md).${yamlError}`,
    );
  }
  const heading = /^#\s+(.+)$/m.exec(m[2]);
  const stem = path.basename(p).replace(/^pr-/, "").replace(/\.md$/, "");
  const worktree = (fm as Record<string, unknown>)["worktree"];
  return {
    path: p,
    // A follow-up's name carries a slug, so its worktree comes from frontmatter (SW-103).
    dir: typeof worktree === "string" && worktree.trim() ? worktree.trim() : stem,
    stem,
    fm: fm as Record<string, unknown>,
    title: heading ? heading[1].trim() : "",
    body: heading ? m[2].slice(heading.index + heading[0].length).replace(/^\s*\n/, "") : m[2],
  };
}

/**
 * The PR files every `pr` step works on: each `worktree:` checked before any git runs in it. One that
 * isn't this workspace's own worktree (out of bounds, or removed since) is left out with a warning, so
 * nothing runs in its folder and the other PRs carry on.
 */
export function readPrFiles(ws: string): PrFile[] {
  return listPrFiles(ws).filter((f) => {
    const why = notOwnWorktree(ws, f.dir);
    if (why)
      warn(
        `${f.path}: worktree: ${f.dir} is not one of this workspace's worktrees (${why}); skipped until it names a code worktree folder in the workspace.`,
      );
    return !why;
  });
}

// A BOM before the --- still opens frontmatter.
const FM_OPEN = /^﻿?---\r?\n/;

/**
 * A `pr-*.md` is a PR file unless it is plainly a helper (SW-1440): no frontmatter at all, such as a PR body,
 * or frontmatter that parses with none of `repo`, `branch` or `adopted` (`pr adopt --no-pr` writes only that
 * one). Frontmatter that is unclosed or isn't YAML counts as a PR file, so parsePrFile fails on it loudly, as
 * before. Not `status`: stage outputs carry one too.
 */
export function isPrFileText(text: string): boolean {
  if (!FM_OPEN.test(text)) return false;
  const block = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (block === undefined) return true;
  let fm: unknown;
  try {
    fm = YAML.parse(block);
  } catch {
    return true;
  }
  // YAML reads quoted and indented keys the same as plain ones.
  return (
    typeof fm === "object" &&
    fm !== null &&
    ["repo", "branch", "adopted"].some((k) => Object.hasOwn(fm, k))
  );
}

// Once per file per process: the daemon reads the PR files on every status poll.
const warnedNotPr = new Set<string>();

/**
 * The PR files as written, `worktree:` unchecked: only for reading state (lifecycle, check-in,
 * abandon), which runs nothing in the folder, so a bad `worktree:` can't hide the workspace's state.
 */
export function listPrFiles(ws: string): PrFile[] {
  const dir = prFileDir(ws);
  if (!dir) return [];
  let names: string[] = [];
  try {
    names = fs
      .readdirSync(dir)
      .filter((n) => /^pr-.+\.md$/.test(n))
      .sort();
  } catch {
    /* no dir yet — no PR files */
  }
  return names
    .map((n) => path.join(dir, n))
    .filter((p) => {
      const text = fs.readFileSync(p, "utf8");
      if (isPrFileText(text)) return true;
      const why = FM_OPEN.test(text)
        ? "no repo:, branch: or adopted: in its frontmatter"
        : "no frontmatter";
      if (!warnedNotPr.has(p))
        warn(
          `${p}: ${why}, so it is not read as a PR file. If it is one, add repo: and branch: (pr-rules.md); if it is a helper, give it a name that doesn't start with pr- (e.g. body-<repo>.md).`,
        );
      warnedNotPr.add(p);
      return false;
    })
    .map(parsePrFile);
}

/**
 * Why *name* is not one of this workspace's own worktrees, or null when it is. Every pr step runs git
 * (fetch, push, `push origin --delete` at close-out) in `path.join(ws, name)`, and an agent can write
 * `worktree:`, so it must be a folder directly in the workspace (or its `code/`), after symlinks, holding a `.git` (SW-1300).
 * Plain fs, so no git runs on a folder or git config the agent chose: git can run commands from config
 * (`core.fsmonitor`).
 */
export function notOwnWorktree(ws: string, name: string): string | null {
  if (!name || path.isAbsolute(name) || name !== path.basename(name) || name.startsWith("."))
    return "not a folder name";
  const dir = repoDir(ws, name);
  if (!fs.existsSync(path.join(dir, ".git"))) return "no .git in it";
  // The parent is `<ws>` or `<ws>/code`, resolved from the real workspace, so a symlinked `code/` is out too.
  const parent = path.join(fs.realpathSync(ws), path.relative(ws, path.dirname(dir)));
  return path.dirname(fs.realpathSync(dir)) === parent ? null : "it leads out of the workspace";
}

/**
 * Whether a git config may turn `extensions.worktreeConfig` on: a line names it and is not, as a whole, a comment,
 * another key's value, a plain `[branch "…"]` header or the key plainly off. Refusing one too many is safe.
 */
const mayUseWorktreeConfig = (config: string) =>
  config
    .split("\n")
    .some(
      (line) =>
        /worktreeconfig/i.test(line) &&
        !/^\s*(?:[#;]|(?!worktreeconfig\b)[a-z][a-z0-9-]*\s*=|\[branch "[^"\\]*"\]\s*$|worktreeconfig\s*=\s*(?:false|no|off|0)\s*$)/i.test(
          line,
        ),
    );

/**
 * The folder of this workspace's own worktree *name*, and *run* with every `git -C <dir>` pinned to the git folder
 * checked here; or why it isn't one. For the steps that rewrite refs (push, autosquash, rebase) or reply on GitHub:
 * its `.git` must be a file pointing into a repo under the repos root, since a clone keeps its git config in the
 * workspace (SW-717). A workspace can rewrite that file, and its containers the git folder's `commondir`, after the
 * check, so git is told both folders and reads its config from the source repo (SW-1679).
 * shortcut: git still finds refs through `commondir`, so it can be shown wrong branches, but runs nothing from there;
 * revisit when a git version takes refs from GIT_COMMON_DIR too.
 */
export function ownWorktree(
  ws: string,
  name: string,
  run: Run,
): { dir: string; run: Run } | { why: string } {
  const bad = notOwnWorktree(ws, name);
  if (bad) return { why: bad };
  const dir = repoDir(ws, name);
  const git = worktreeGitdir(dir);
  if ("why" in git) return git;
  const common = path.resolve(git.gitdir, "../..");
  const config = path.join(common, "config");
  // With it on, git also reads `config.worktree` from the git folder the containers can write.
  if (fs.existsSync(config) && mayUseWorktreeConfig(fs.readFileSync(config, "utf8")))
    return { why: `${config} sets extensions.worktreeConfig, which this command does not support` };
  const pin = { GIT_DIR: git.gitdir, GIT_COMMON_DIR: common, GIT_WORK_TREE: dir };
  return {
    dir,
    run: (bin, args, cwd, env, timeoutMs) => {
      const at = args.indexOf("-C");
      if (bin !== "git" || at < 0 || args[at + 1] !== dir)
        return run(bin, args, cwd, env, timeoutMs);
      // A folder committed as a submodule brings its own git config, which status would read.
      const flags = args[at + 2] === "status" ? ["--ignore-submodules=dirty"] : [];
      return run(bin, [...args, ...flags], cwd, { ...env, ...pin }, timeoutMs);
    },
  };
}

/** The real git folder of *dir*, a worktree of a repo under the repos root, or why it isn't one. Plain fs, as above. */
function worktreeGitdir(dir: string): { gitdir: string } | { why: string } {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, ".git"), "utf8");
  } catch {
    return { why: "a clone, not a worktree" }; // a `.git` folder
  }
  // Read as git does: the whole file is one path, and a symlink in it is followed before the `..` after it (SW-1651).
  const link = /^gitdir: ([^\r\n]+)[\r\n]*$/.exec(text)?.[1] ?? "";
  // Node reads every byte that isn't UTF-8 as this character; git would follow the byte itself.
  if (link.includes("\uFFFD")) return { why: "its .git is not UTF-8" };
  let gitdir: string;
  let rel: string;
  let real: string;
  try {
    gitdir = fs.realpathSync.native(path.isAbsolute(link) ? link : `${dir}/${link}`);
    rel = path.relative(fs.realpathSync.native(getReposRoot()), gitdir);
    real = fs.realpathSync.native(dir);
  } catch {
    return { why: "its .git leads nowhere" };
  }
  // By default workspaces and repos share a root, so the workspace itself could pose as the source repo.
  if (real.startsWith(path.resolve(gitdir, "../../..") + path.sep))
    return { why: "a worktree of a repo that holds it" };
  return /^[^/\\]+[/\\]\.git[/\\]worktrees[/\\][^/\\]+$/.test(rel)
    ? { gitdir }
    : { why: "not a worktree of a repo under the repos root" };
}

/**
 * Why *ws* is not a real workspace, or null. The folder's name says which branch is its own, so one an agent made
 * inside its workspace doesn't count (SW-1709). A worktree's `gitdir` back-link proves nothing: containers can write it.
 */
export function strayWorkspace(ws: string): string | null {
  const root = workspacesRoot();
  const real = fs.existsSync(root) ? fs.realpathSync(root) : root;
  return path.dirname(fs.realpathSync(ws)) === real
    ? null
    : `${ws} is not a workspace directly in ${real}`;
}

/** Why *f* must not be written, or null: {@link strayWorkspace}, or it is a link, whose target the write would change. */
export function strayFile(ws: string, f: PrFile): string | null {
  const stray = strayWorkspace(ws);
  if (stray) return stray;
  // A hard link has no other path to find, only a second name.
  const inside = fs.realpathSync(f.path).startsWith(fs.realpathSync(ws) + path.sep);
  return inside && fs.statSync(f.path).nlink === 1
    ? null
    : `${f.path} links out of the workspace, or is a hard link that may`;
}

/** The branch init gives *ws*, by its real folder name: a link's name could be another workspace's. */
export const ownBranch = (ws: string): string =>
  `${os.userInfo().username}/${path.basename(fs.realpathSync(ws))}`;

/**
 * The other workspace that *branch*, an `<own>-…` one, belongs to by its name: its own branch or a follow-up of it.
 * shortcut: a closed workspace, or one on another machine, isn't seen; ask GitHub who opened the PR if that matters.
 */
export function branchTakenBy(branch: string, own: string): string | undefined {
  const root = workspacesRoot();
  if (!fs.existsSync(root)) return undefined;
  const name = path.basename(own) + branch.slice(own.length);
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => !e.isFile() && e.name.startsWith(`${path.basename(own)}-`))
    .map((e) => e.name)
    .find((w) => name === w || name.startsWith(`${w}-`) || name.startsWith(`${w}/`));
}

/**
 * Whether *branch* belongs to the workspace whose {@link ownBranch} is *own* and whose PR files are *all*.
 * `<own>-<slug>` is a `pr new` follow-up only once a PR on the plain branch settled; else it is another workspace's.
 * An agent can write that settled status itself, so {@link branchTakenBy} is asked too.
 */
export const isOwnBranch = (branch: string, own: string, all: PrFile[]): boolean =>
  branch === own ||
  (branch.startsWith(`${own}-`) &&
    all.some((f) => f.fm["branch"] === own && PAST_MERGE.has(statusOf(f))) &&
    !branchTakenBy(branch, own));

/** An `undefined` field is removed from the frontmatter. */
export function writePrFields(file: PrFile, fields: Record<string, string | undefined>): void {
  updateNoteStatus(file.path, fields);
  Object.assign(file.fm, fields);
}

/** No dash or dot, so git can't read it as an option or a range. */
export const isCommitName = (v: string): boolean => /^\w+$/.test(v);
export const statusOf = (f: PrFile): string => String(f.fm["status"] ?? "draft").trim();
export const reason = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** `review_asks:` (SW-1458, `pr thread --ask`) holds one `<thread id> <url> <question>` per line. */
export function reviewAsks(f: PrFile): Array<{ id: string; url: string; text: string }> {
  return reason(f.fm["review_asks"])
    .split("\n")
    .map((l) => l.trim().split(" "))
    .filter((w) => w.length >= 2 && w[0]?.startsWith("PRRT_"))
    .map(([id, url, ...text]) => ({ id: id as string, url: url as string, text: text.join(" ") }));
}

/**
 * Tells where a workspace is in its life, from its PR files and `closeout.md`
 * alone. Runs in-process and synchronously; it reads only local files (no `gh`,
 * no network), so it is cheap to call often. Run {@link refreshPrStatus} first
 * for the latest state from GitHub.
 *
 * @param ws - The workspace folder's absolute path, e.g. from {@link resolveWorkspaceDir}.
 * @returns `state`: `working`, `ready` (every PR approved), `pr-open`, `merged`,
 * `shipped`, `closed-out` or `abandoned`; and `prs`, one entry per PR file.
 * A workspace with no PR files, or a malformed one, reads as `working`.
 *
 * @example
 * ```ts
 * import { lifecycleOf, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const { state, prs } = lifecycleOf(await resolveWorkspaceDir("my-workspace"));
 * console.log(state, prs.map((p) => `${p.stem}: ${p.status}`).join(", "));
 * ```
 */
export function lifecycleOf(ws: string): {
  /** Where the workspace is, from its PR files and `closeout.md`. */
  state: Lifecycle;
  /** One entry per PR file in the propose stage. */
  prs: Array<{
    /** The code worktree's folder name. */
    dir: string;
    /** The file name without `pr-` and `.md`. */
    stem: string;
    /** The file's `status:` (`draft`, `approved`, `open`, `merged`, `shipped`, …). */
    status: string;
    /** The opened PR's URL, or null before `pr open`. */
    url: string | null;
    /** The release tag that shipped it, or null. */
    release: string | null;
    /** True when the PR file opts out of waiting for a release. */
    skip_release: boolean;
    /** The merged PR changed its service registry fragment and the machine registry hasn't been synced yet. */
    registry_sync: boolean;
    /** Review threads `pr thread --ask` left open for the person. */
    review_asks: Array<{
      /** The thread's GraphQL id (`PRRT_…`). */
      id: string;
      /** The thread's first comment URL. */
      url: string;
      /** The question asked. */
      text: string;
    }>;
    /** Absolute path of the PR file. */
    path: string;
  }>;
} {
  let files: PrFile[] = [];
  try {
    files = listPrFiles(ws);
  } catch {
    /* a malformed PR file reads as still working; the gate reports it */
  }
  const prs = files.map((f) => ({
    dir: f.dir,
    stem: f.stem,
    status: statusOf(f),
    url: f.fm["url"] ? String(f.fm["url"]) : null,
    release: f.fm["release"] ? String(f.fm["release"]) : null,
    skip_release: Boolean(reason(f.fm["skip_release"])),
    registry_sync: f.fm["registry_sync"] === "needed",
    review_asks: reviewAsks(f),
    path: f.path,
  }));
  const all = (set: Set<string>) => prs.every((p) => set.has(p.status));
  let state: Lifecycle;
  if (fs.existsSync(path.join(ws, "closeout.md"))) state = "closed-out";
  else if (!prs.length) state = "working";
  else if (all(new Set(["abandoned"]))) state = "abandoned";
  else if (all(SETTLED)) state = "shipped";
  else if (all(PAST_MERGE)) state = "merged";
  else if (prs.some((p) => p.status === "open")) state = "pr-open";
  else if (all(new Set(["approved"]))) state = "ready";
  else state = "working";
  return { state, prs };
}

/** Why removing *ws* would lose unshipped work; empty when it is safe. */
export async function removalBlockers(
  ws: string,
  worktrees: Array<{ repo: string; dir: string }>,
  run: Run = execRun,
): Promise<string[]> {
  const edit = standardsEditBlocker(ws);
  if (fs.existsSync(path.join(ws, "closeout.md"))) return edit ? [edit] : [];
  const files = listPrFiles(ws);
  const out: string[] = edit ? [edit] : [];
  for (const { repo, dir } of worktrees) {
    const mine = files.filter((x) => x.dir === repo);
    const open = mine.find((x) => statusOf(x) === "open");
    if (open) {
      out.push(`${repo}: PR is open (${open.fm["url"]})`);
      continue;
    }
    if (mine.length && mine.every((x) => PAST_MERGE.has(statusOf(x)))) continue;
    const f = mine.find((x) => !PAST_MERGE.has(statusOf(x)));
    const base = f?.fm["base"] ? `origin/${f.fm["base"]}` : await originBase(dir, run);
    const n = (await commitsAhead(dir, base, run)) ?? 0;
    if (n > 0) out.push(`${repo}: ${n} commit(s) not on ${base} and no merged PR`);
  }
  return out;
}

/** Origin's default branch as a remote ref: `origin/HEAD`, else `origin/main`. */
export async function originBase(dir: string, run: Run = execRun): Promise<string> {
  const head = await run("git", ["-C", dir, "rev-parse", "--abbrev-ref", "origin/HEAD"]);
  const base = head.stdout.trim();
  // A worktree can point origin/HEAD at a branch named `--…`, which git would read as an option.
  return head.code === 0 && base && !base.startsWith("-") ? base : "origin/main";
}

/** Commits on *dir*'s HEAD that *base* (default: origin's default branch) lacks; null when git can't tell. */
export async function commitsAhead(
  dir: string,
  base?: string,
  run: Run = execRun,
): Promise<number | null> {
  const ahead = await run("git", [
    "-C",
    dir,
    "rev-list",
    "--count",
    `${base ?? (await originBase(dir, run))}..HEAD`,
  ]);
  return ahead.code === 0 ? Number(ahead.stdout.trim()) : null;
}

export function renderCloseout(prs: PrFile[], issue: string, note?: string): string {
  const cell = (v: unknown) => (v ? String(v).replace(/\|/g, "\\|") : "—");
  return [
    "# Close-out",
    "",
    `Date: ${new Date().toISOString().slice(0, 10)}`,
    `Issue: ${issue}`,
    ...(note ? [note] : []),
    "",
    "| repo | PR | status | merge_sha | release | reason |",
    "|---|---|---|---|---|---|",
    ...prs.map(
      (f) =>
        `| ${cell(f.fm["repo"] ?? f.dir)} | ${cell(f.fm["url"])} | ${statusOf(f)} | ${cell(f.fm["merge_sha"])} | ${cell(f.fm["release"])} | ${cell(f.fm["reason"])} |`,
    ),
    "",
  ].join("\n");
}

/** `--abandon`: record *why* on every unsettled PR file and in closeout.md. */
export function abandonWorkspace(ws: string, why: string): void {
  const files = listPrFiles(ws);
  for (const f of files)
    if (!SETTLED.has(statusOf(f))) writePrFields(f, { status: "abandoned", reason: why });
  fs.writeFileSync(
    path.join(ws, "closeout.md"),
    renderCloseout(files, "not closed (abandoned)", `Abandoned: ${why}`),
  );
}
