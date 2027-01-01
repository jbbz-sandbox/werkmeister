/**
 * Shared git-worktree helpers for workspaces.
 *
 * `werkmeister workspace new` creates the workspace ROOT (a worktree of the
 * workspace repo); `werkmeister workspace init` reconciles the nested
 * per-repo worktrees against the desired set declared in
 * `.werkmeister/workspace.yml`. Both commands share the primitives here so
 * worktree creation/removal behaves identically wherever it runs — and so the
 * two command modules don't import each other (avoids a circular import).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { ProcError, run } from "./proc.js";
import { CommitUnsure, recordIndex } from "./record_git.js";
import { info, warn } from "./reporter.js";
import { REPOS_DIR, repoDirs, repoRel, usesCodeDir } from "./workspace_layout.js";

// ---------------------------------------------------------------------------
// Workspace .gitignore (managed section)
// ---------------------------------------------------------------------------

const _GITIGNORE_MARKER = "# --- sandbox workspace (managed section)"; // name-check: ignore

const _GITIGNORE_HEADER =
  `${_GITIGNORE_MARKER} -----------------------------------\n` +
  "# Repo worktrees in this workspace (the code/ folder, or each repo by name in older\n" +
  "# workspaces). Rewritten by `werkmeister workspace init` on each run; rules above\n" +
  "# come from the repo's main.\n";

// Ignored besides the repo worktree dirs: secrets (.env.<svc> holds each
// service's resolved secrets) and files `up`, the PR gate and the agent-state hook
// rewrite at runtime — compose.yml carries the slot's ports, and the slot lives on
// container labels — which would otherwise leave the record branch dirty (SW-144).
// The other generated projections (.claude/, AGENTS.md, CLAUDE.md, .mcp.json, .werkmeister/*)
// are deliberately TRACKED — versioned workspace state is the point of the root repo.
export const RUNTIME_FILES = [
  "compose.yml",
  "compose.gate.yml",
  ".werkmeister/agent-state.json",
  // SW-487: per-session hook records (they hold Bash command text) and system notices.
  ".werkmeister/sessions/",
  // SW-532: chat text the OpenCode plugin writes for the dashboard's live tail.
  ".werkmeister/opencode-live/",
  ".werkmeister/notices.json",
  ".werkmeister/last-exec",
  // SW-1708: the run's one handover to a new session.
  ".werkmeister/handover.json",
  ".werkmeister/handover-asked",
  ".werkmeister/build-started",
  // SW-1213: there only while a gate runs.
  ".werkmeister/gate-running",
  ".werkmeister/starts.json",
  // SW-777: which stages already have their stage.done event.
  ".werkmeister/stage-done/",
  // SW-1780: the window read for each session's one context warning.
  ".werkmeister/context-warned/",
  // SW-1533: holds the workspace token on harness: cursor.
  ".cursor/mcp.json",
  ".werkmeister/token",
  // Held pr watch wakes: SW-418's wake-nudge.json, SW-444's per-session file and its
  // .claimed/.tmp leftovers. A glob; git rm --cached expands it as a pathspec too.
  ".werkmeister/wake-nudge*",
  // SW-1137: agent_state.ts writes these at runtime (idle stop, pause, capacity queue); *.tmp are writeAtomic leftovers.
  ".werkmeister/last-stop.json",
  ".werkmeister/paused.json",
  ".werkmeister/resume-nudge.json",
  ".werkmeister/waiting.json",
  ".werkmeister/*.tmp",
  // SW-1273: pr status's lock and the standards gate's per-session state. gate-runs-* stays
  // tracked: pr open commits the retry counters with the gate logs (SW-778, SW-1001).
  ".werkmeister/pr-status.lock",
  ".werkmeister/.gate/",
  // SW-1516: a worktree of the standards repo, there while an edit is not published.
  ".werkmeister/standards-edit/",
  // SW-1535: icm's gate manifest holds this machine's path to each standard; init, up and skills sync rewrite it.
  ".werkmeister/standards.json",
];
const _GITIGNORE_GENERATED = [
  "/.env",
  "/.env.*",
  ...RUNTIME_FILES.map((file) => `/${file}`),
] as const;

/** An ignore rule does not untrack a file an older init committed (compose.yml was). */
function untrackRuntimeFiles(workspaceDir: string): void {
  const git = recordIndex(workspaceDir);
  if (!git || "why" in git) return; // the record commit that follows says why
  const untrack = ["rm", "--cached", "--quiet", "--ignore-unmatch", "--", ...RUNTIME_FILES];
  try {
    run(["git", "-C", workspaceDir, ...untrack, ...git.skip], { capture: true, pin: git.pin });
    git.save();
  } catch (exc) {
    warn(`Could not untrack the generated files in ${workspaceDir}: ${(exc as Error).message}`);
  } finally {
    git.close();
  }
}

/**
 * Append the generated-file rules a workspace .gitignore written before them lacks.
 * `werkmeister feature up` writes these files without rerunning init-workspace, and
 * close-out (removeWorkspace) commits tracked changes and pushes.
 */
export function ensureGeneratedIgnored(workspaceDir: string): void {
  const gitignorePath = path.join(workspaceDir, ".gitignore");
  let existing = "";
  try {
    existing = fs.readFileSync(gitignorePath, "utf8");
  } catch {
    /* absent */
  }
  const have = new Set(existing.split("\n").map((line) => line.trim()));
  const missing = _GITIGNORE_GENERATED.filter((rule) => !have.has(rule));
  if (!missing.length) return;
  const joiner = existing && !existing.endsWith("\n") ? "\n" : "";
  fs.appendFileSync(gitignorePath, `${joiner}${missing.join("\n")}\n`);
  untrackRuntimeFiles(workspaceDir);
}

/**
 * Rewrite the managed section of the workspace root's .gitignore.
 *
 * Ignores the nested repo worktree dirs (which vary per workspace and change
 * as repos are added/removed) plus .env and runtime files. Everything else — the projected
 * .claude/, generated context files, workspace.yml, notes — stays tracked.
 * The repo's own .gitignore rules (the branch is cut from its main) sit above
 * the marker and are preserved; only the managed section below it is replaced,
 * so a changed repo set is reflected on every reconcile.
 */
export function writeWorkspaceGitignore(workspaceDir: string, repos: string[]): void {
  // One rule for the whole `code/` folder, so a repo added later needs no rewrite.
  const repoLines = usesCodeDir(workspaceDir)
    ? [`/${REPOS_DIR}/`]
    : repos.map((repo) => `/${repo}/`);
  const lines = [...repoLines, ..._GITIGNORE_GENERATED];
  const section = _GITIGNORE_HEADER + lines.join("\n") + "\n";
  const gitignorePath = path.join(workspaceDir, ".gitignore");
  let existing =
    fs.existsSync(gitignorePath) && fs.statSync(gitignorePath).isFile()
      ? fs.readFileSync(gitignorePath, "utf8")
      : "";
  if (existing.includes(_GITIGNORE_MARKER)) {
    existing = existing.slice(0, existing.indexOf(_GITIGNORE_MARKER)).replace(/\n+$/, "");
    existing = existing ? `${existing}\n` : "";
  }
  const joiner = existing && !existing.endsWith("\n") ? "\n" : "";
  fs.writeFileSync(gitignorePath, existing + joiner + (existing ? "\n" : "") + section);
  untrackRuntimeFiles(workspaceDir);
}

function codeWorkspacePath(workspaceDir: string): string {
  return path.join(workspaceDir, `${path.basename(workspaceDir)}.code-workspace`);
}

/** What an editor should open for the workspace: its .code-workspace file when it has one, else the folder. */
export function editorTarget(workspaceDir: string): string {
  const file = codeWorkspacePath(workspaceDir);
  return fs.existsSync(file) ? file : workspaceDir;
}

/**
 * Write `<ws>/<ws name>.code-workspace`: the root plus each repo as its own
 * folder, so editors show every repo's changes even though the root repo
 * ignores `code/`. Overwritten whole each time; the file is werkmeister's.
 */
export function writeCodeWorkspace(workspaceDir: string, repos: string[]): void {
  const folders = [
    { name: "workspace", path: "." },
    ...repos.map((repo) => ({ name: repo, path: repoRel(workspaceDir, repo) })),
  ];
  fs.writeFileSync(codeWorkspacePath(workspaceDir), `${JSON.stringify({ folders }, null, 2)}\n`);
}

// ---------------------------------------------------------------------------
// Repo resolution
// ---------------------------------------------------------------------------

/**
 * Resolve which repos to create worktrees for.
 *
 * Returns `[repos, services, unknownServices]`:
 *
 * - `repos`: sorted, de-duplicated repo names — the union of the explicit
 *   `repos` list and the repos that own each requested `service`.
 * - `services`: the cleaned `services` list.
 * - `unknownServices`: requested services with neither a `repo` nor an `image`
 *   in `services.yaml` (missing ones included).
 */
export function resolveRepos(
  reposArg: string | null | undefined,
  servicesArg: string | null | undefined,
  servicesConfig: Record<string, any>,
): [string[], string[], string[]] {
  const repos = new Set<string>();

  const explicit = (reposArg ?? "")
    .split(",")
    .map((r) => r.trim())
    .filter((r) => r);
  for (const repo of explicit) {
    repos.add(repo);
  }

  const services = (servicesArg ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s);
  const unknown: string[] = [];
  for (const svc of services) {
    const svcDef = servicesConfig[svc];
    const def =
      typeof svcDef === "object" && svcDef !== null && !Array.isArray(svcDef) ? svcDef : {};
    if (def["repo"]) {
      repos.add(def["repo"]);
    } else if (typeof def["image"] !== "string" || !def["image"]) {
      // An image-only service (SW-230) runs with no worktree; one with neither has nothing to run.
      unknown.push(svc);
    }
  }

  return [[...repos].sort(), services, unknown];
}

// ---------------------------------------------------------------------------
// Git worktree primitives
// ---------------------------------------------------------------------------

/** A credential prompt or a remote that never answers would hang a create; this bounds each network call. */
// Long enough for a big repo after a long gap; a credential prompt fails at once (GIT_TERMINAL_PROMPT=0).
const NETWORK_TIMEOUT_S = 300;

/**
 * Resolve the source repo's default branch as a remote ref (e.g. `origin/main`).
 *
 * Fetches `origin` first so the new branch is cut from up-to-date history, unless *fetch* is
 * false because this create already fetched it (SW-1282). A fetch that times out throws, naming
 * the repo; one that fails fast leaves the local refs as they are.
 * Falls back to `origin/main` / `origin/master` if `origin/HEAD` is unset.
 */
export function defaultBaseRef(
  src: string,
  { fetch = true, timeout = NETWORK_TIMEOUT_S }: { fetch?: boolean; timeout?: number } = {},
): string {
  // No --prune: other workspaces read this shared clone's remote-tracking refs (as syncToBase, SW-1281);
  // no auto gc or maintenance, whose repack races them (SW-1125).
  if (fetch)
    networkGit(
      src,
      ["-c", "gc.auto=0", "-c", "maintenance.auto=false", "fetch", "origin", "--quiet"],
      timeout,
    );
  return baseRef(src);
}

/** A git call that talks to origin, bounded: a timeout throws naming the repo, any other result returns. */
function networkGit(src: string, args: string[], timeout = NETWORK_TIMEOUT_S) {
  try {
    // A credential prompt fails at once; the timeout is for a remote that stops answering.
    return run(["git", "-C", src, ...args], {
      capture: true,
      timeout,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  } catch (e) {
    if (e instanceof ProcError && e.code === "ETIMEDOUT")
      throw new Error(
        `${path.basename(src)}: \`git ${args.filter((a) => !a.startsWith("-") && !a.includes("=")).join(" ")}\` timed out after ${timeout} s (a remote that stopped answering)`,
      );
    throw e;
  }
}

/** `defaultBaseRef` without the fetch: origin/HEAD, else origin/main or origin/master; throws if none. */
export function baseRef(src: string): string {
  const originHead = (): string | null => {
    const result = run(["git", "-C", src, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], {
      capture: true,
    });
    const ref = result.stdout.trim();
    const prefix = "refs/remotes/";
    if (result.status === 0 && ref.startsWith(prefix)) {
      return ref.slice(prefix.length);
    }
    return null;
  };

  let head = originHead();
  if (head) {
    return head;
  }

  // origin/HEAD not recorded locally — ask the remote, then retry.
  networkGit(src, ["remote", "set-head", "origin", "--auto"]);
  head = originHead();
  if (head) {
    return head;
  }

  for (const cand of ["origin/main", "origin/master"]) {
    const ok = run(["git", "-C", src, "rev-parse", "--verify", "--quiet", cand], {
      capture: true,
    });
    if (ok.status === 0) {
      return cand;
    }
  }

  // SW-927: say why when the cause is a missing remote, and how to add it.
  if (run(["git", "-C", src, "remote", "get-url", "origin"], { capture: true }).status !== 0) {
    const branch =
      run(["git", "-C", src, "branch", "--show-current"], { capture: true }).stdout.trim() ||
      "main";
    throw new Error(
      `${src} has no \`origin\` remote. Add one and push the default branch:\n` +
        `  git -C ${src} remote add origin <url> && git -C ${src} push -u origin ${branch}`,
    );
  }
  throw new Error(`Could not determine default branch for ${src}`);
}

/** SW-927: why *src* can't be a workspace's code repo (missing, not git, no origin, no base), or null. */
export function repoSourceProblem(
  src: string,
  opts: { fetch?: boolean; timeout?: number } = {},
): string | null {
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) return `${src} not found`;
  if (run(["git", "-C", src, "rev-parse", "--git-dir"], { capture: true }).status !== 0)
    return `${src} is not a git repository`;
  try {
    defaultBaseRef(src, opts);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/** True when `dir` is a git working tree (worktree `.git` file or a `.git` dir). */
export async function hasGit(dir: string): Promise<boolean> {
  try {
    await fs.promises.access(path.join(dir, ".git"));
    return true;
  } catch {
    return false;
  }
}

/** The workspace's git worktrees (the repo checkouts). */
export async function listRepoWorktrees(
  workspaceDir: string,
): Promise<Array<{ repo: string; dir: string }>> {
  return repoDirs(workspaceDir).map((dir) => ({ repo: path.basename(dir), dir }));
}

const firstLine = (s: string) => s.trim().split("\n")[0] ?? "";

/**
 * SW-271: bring each code worktree up to its base when a run starts, so research never maps stale code.
 * A branch with no commits of its own is fast-forwarded; any other is only reported. One line per worktree;
 * never throws, so the run start never fails on it.
 */
export function syncToBase(
  worktrees: Array<{ repo: string; dir: string }>,
): Array<{ ok: boolean; text: string }> {
  return worktrees.map(({ repo, dir }) => {
    const ok = (text: string) => ({ ok: true, text: `${repo}: ${text}` });
    const warn = (text: string) => ({ ok: false, text: `${repo}: ${text}` });
    const git = (...args: string[]) =>
      // A credential prompt would hang the stage; 60 s bounds a slow or stuck fetch.
      run(["git", "-C", dir, ...args], { capture: true, timeout: 60 });
    // The source clone is shared: no auto gc/maintenance, whose repack can race another workspace
    // (SW-1125), and no --prune, which deletes the remote-tracking refs other workspaces read (SW-1281).
    const fetch = git(
      "-c",
      "gc.auto=0",
      "-c",
      "maintenance.auto=false",
      "fetch",
      "origin",
      "--quiet",
    );
    if (fetch.status !== 0)
      return warn(
        `could not fetch origin (${firstLine(fetch.stderr) || "timed out"}), left as is; re-check with \`werkmeister issue start\``,
      );
    let base: string;
    try {
      base = baseRef(dir);
    } catch {
      return warn("no base branch found, left as is");
    }
    const count = (range: string) => Number(git("rev-list", "--count", range).stdout.trim());
    const behind = count(`HEAD..${base}`);
    if (behind === 0) return ok(`at ${base}`);
    if (count(`${base}..HEAD`) > 0)
      return warn(`${behind} commits behind ${base} (has its own commits, left as is)`);
    if (worktreeIsDirty(dir))
      return warn(`${behind} commits behind ${base} (uncommitted changes, not fast-forwarded)`);
    const ff = git("merge", "--ff-only", "--quiet", base);
    return ff.status === 0
      ? ok(`fast-forwarded ${behind} commits to ${base}`)
      : warn(`fast-forward failed (${firstLine(ff.stderr)}), ${behind} commits behind ${base}`);
  });
}

/**
 * Create a worktree at *dest* on *branch* cut from *src*'s default branch.
 *
 * Reuses *branch* if it already exists in *src* (a prior worktree in this
 * workspace created it) so a repo added to an existing workspace lands on the
 * same `<user>/<workspace>` branch as its siblings.
 *
 * A *branch* that exists only on origin was left by an earlier workspace of the
 * same name (close-out keeps the pushed branch). Cutting a fresh one
 * from main would diverge from it and the eventual handoff push would be
 * rejected, so this aborts with the two ways out — unless `force`, which
 * deletes the remote branch first.
 */
export function createWorktree(
  src: string,
  dest: string,
  branch: string,
  // fetch: false when this create's preflight already fetched *src* (SW-1282).
  { force = false, fetch = true }: { force?: boolean; fetch?: boolean } = {},
): void {
  const repo = path.basename(src);
  const exists = run(
    ["git", "-C", src, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
    { capture: true },
  );
  let cmd: string[];
  if (exists.status === 0) {
    info(`  ${repo}: worktree → ${branch} (existing branch)`);
    cmd = ["git", "-C", src, "worktree", "add", dest, branch];
  } else {
    const base = defaultBaseRef(src, { fetch });
    const remote = `origin/${branch}`;
    const onOrigin = run(["git", "-C", src, "rev-parse", "--verify", "--quiet", remote], {
      capture: true,
    });
    if (onOrigin.status === 0 && force) {
      const del = run(["git", "-C", src, "push", "origin", "--delete", branch], { capture: true });
      if (del.status !== 0) {
        throw new Error(`${repo}: could not delete ${remote}: ${del.stderr.trim()}`);
      }
      info(`  ${repo}: deleted ${remote} (--force)`);
    } else if (onOrigin.status === 0) {
      const tip = run(["git", "-C", src, "log", "-1", "--format=%cs %s", remote], {
        capture: true,
      }).stdout.trim();
      throw new Error(
        `${repo}: branch '${branch}' already exists on origin (last commit: ${tip}), ` +
          "left by an earlier workspace of the same name.\n" +
          `  Continue that work (nothing lost):  git -C ${src} branch ${branch} ${remote}\n` +
          "                                      then rerun; the worktree lands on that branch.\n" +
          "  Start over (deletes the remote branch): rerun with --force\n" +
          "  Keep both: pick a different feature name.",
      );
    }
    info(`  ${repo}: worktree → ${branch} (from ${base})`);
    // --no-track: branching from origin/main would set it as upstream, and a plain `git push` then fails (SW-146).
    cmd = ["git", "-C", src, "worktree", "add", "--no-track", "-b", branch, dest, base];
  }
  const result = run(cmd, { capture: true });
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `git worktree add failed for ${repo}`);
  }
  if (exists.status !== 0) {
    // Point upstream at the not-yet-pushed same-named branch so the first plain `git push` creates it.
    for (const [key, value] of [
      ["remote", "origin"],
      ["merge", `refs/heads/${branch}`],
    ]) {
      run(["git", "-C", src, "config", `branch.${branch}.${key}`, value], { capture: true });
    }
  }
}

/**
 * True if the worktree at *dest* has uncommitted changes or untracked files.
 *
 * ponytail: "edits" == working-tree/index dirtiness (git status --porcelain).
 * Unpushed *commits* are not counted — a repo whose only divergence is
 * committed work is treated as safe to remove (the branch survives the
 * worktree removal, so the commits aren't lost). Widen to check ahead/behind
 * if losing committed-but-unpushed work becomes a real risk.
 */
export function worktreeIsDirty(dest: string): boolean {
  const result = run(["git", "-C", dest, "status", "--porcelain"], { capture: true });
  return Boolean(result.stdout.trim());
}

/**
 * Commit *paths* in the workspace at *dir* (every change when empty), on the record
 * branch. True when a commit was made. A plain-directory workspace (no `.git`), a `.git`
 * that isn't the workspace's own and a git failure all commit nothing (a git that ran out
 * of time may have: {@link CommitUnsure}); the last two are warned, never thrown, because
 * the caller's own job (init, up) has already succeeded.
 */
export function commitRecord(dir: string, message: string, paths: string[] = []): boolean {
  const only = paths.length ? ["--", ...paths] : [];
  let own: ReturnType<typeof recordIndex> = null;
  try {
    own = recordIndex(dir);
    if (!own) return false;
    if ("why" in own) throw new Error(own.why);
    const { pin, skip } = own;
    const git = (args: string[], check = true) =>
      run(["git", "-C", dir, ...args], { capture: true, check, pin });
    git(["add", "-A", "--", ...(paths.length ? paths : ["."]), ...skip]);
    if (git(["diff", "--cached", "--quiet", ...only], false).status === 0) return false;
    const notSaved = own.commit(message, paths);
    if (notSaved) warn(`Committed ${message} in ${dir}, but ${notSaved}`);
    return true;
  } catch (exc) {
    const what = exc instanceof CommitUnsure ? "Committing" : "Could not commit";
    warn(`${what} ${message} in ${dir}: ${(exc as Error).message}`);
    return false;
  } finally {
    if (own && "close" in own) own.close();
  }
}
