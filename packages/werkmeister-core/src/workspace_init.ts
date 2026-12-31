/**
 * Workspace creation and reconciliation — the work behind `werkmeister workspace new`
 * and `werkmeister workspace init`.
 *
 * Moved here from `apps/cli/src/commands/workspace.ts` and
 * `.../init_workspace.ts` (note 086 row 5) so `createWorkspace` can call it
 * instead of spawning the CLI that depends on this package (note 087). The two
 * commands are now argv adapters: they parse flags, run the interactive wizard,
 * print the prompt-spec JSON, and translate a failure into an exit code.
 *
 * Two entry points, in the order the CLI runs them:
 *
 *   {@link provisionWorkspace} — create the workspace ROOT (a worktree of the
 *   workspace repo on `<user>/<workspace>`), write
 *   `.werkmeister/workspace.yml`, hand off to `initWorkspace`, and commit.
 *
 *   {@link initWorkspace} — reconcile the nested per-repo worktrees against
 *   that config and (re)generate AGENTS.md, .env, compose.yml, the
 *   projected .claude/ skills+agents, .mcp.json and .werkmeister/*. Idempotent.
 *
 * Nothing here prints or exits: every message goes through the ambient reporter
 * and every fatal path throws {@link WorkspaceInitError} *after* its `[err]`
 * line has been emitted, so the CLI exits 1 without printing it twice and an
 * in-process caller survives (note 070 §3).
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as YAML from "yaml";

import { writeNudge } from "./agent_state.js";
import { presentArchetypes } from "./archetypes.js";
import { installedBrowserPath } from "./browser.js";
import { Colors } from "./colors.js";
import { ensureSharedVolumes, retireLegacyProject, workspaceComposeArgv } from "./compose.js";
import { COMPOSE_FILE } from "./compose_file.js";
import {
  dotDir,
  envVar,
  expandUser,
  findWorkspaceByManifest,
  getReposRoot,
  loadArchetypes,
  loadMcpServers,
  loadServices,
  servicesLocalYamlPath,
} from "./config.js";
import { daemonPort } from "./daemon_client.js";
import {
  DEVCONTAINER_FILE,
  removeGeneratedDevcontainer,
  writeWorkspaceDevcontainer,
} from "./devcontainer_gen.js";
import { logsDir } from "./dot_dir.js";
import { SandboxError, WorkspaceError } from "./errors.js";
import { workspaceUnder } from "./gate.js";
import { generateWorkspaceCompose, seedWorkspaceMetadataEnv } from "./generate.js";
import { candidateWorkspaceRoots, loadPaths, loadWorkspaceRepo } from "./global_config.js";
import { harnessLayoutFor, parseHarnessId, writePermissionProbe } from "./harness/layout.js";
import { HARNESS_IDS } from "./harness/types.js";
import {
  fetchIssueSnapshot,
  IssueFetchError,
  type IssueSnapshot,
  readIssueRef,
  writeIssueCopy,
} from "./issue_snapshot.js";
import { claimIssue } from "./issue_status.js";
import {
  issueTracker,
  issueTrackerOrNull,
  projectForIssue,
  projectForRepos,
} from "./issue_tracker.js";
import { liveSessions } from "./lifecycle.js";
import {
  OLD_RECORD_CLONE,
  originFix,
  originMismatch,
  recordCheckout,
  recordCloneNames,
  recordRepoSlug,
  workspaceRepoUrl,
} from "./machine_setup.js";
import {
  resolveWorkspaceMcpServers,
  validateArchetypeMcpServers,
  writeWorkspaceMcp,
} from "./mcp_gen.js";
import { timed } from "./metrics.js";
import { modelTiers } from "./model_tiers.js";
import { pluginDriftWarnings } from "./plugin_check.js";
import { run as procRun } from "./proc.js";
import { disabledRepos, syncRegistry } from "./registry_sync.js";
import { error, info, passthrough, raw, success, warn } from "./reporter.js";
import { upServices } from "./scheduler_state.js";
import { repoDirs } from "./standards.js";
import { workspaceStageText } from "./strategies/icm.js";
import { templateFor } from "./strategies/icm_templates.js";
import {
  parseStrategyId,
  reportLeftovers,
  STRATEGY_IDS,
  strategyById,
} from "./strategies/index.js";
import type { IssueRef } from "./strategies/types.js";
import { workspaceScripts, writeFixtureWrapper, writeTempHomeWrapper } from "./temp_home.js";
import { REPOS_DIR, repoDir, repoRel } from "./workspace_layout.js";
import {
  _INPUT_FIELDS,
  _WORKSPACE_CONFIG_NAMES,
  expandUserPath,
  loadConfigFile,
  loadSandboxServiceConfigs,
  loadWorkspaceConfig,
  readModel,
  resolveInputs,
  resolveModelInput,
  slugToTask,
} from "./workspace_prompts.js";
import { validateArchetypeSkills, writeArchetypeSkills } from "./workspace_skills.js";
import { mintWorkspaceToken, workspaceTokenFile } from "./workspace_token.js";
import { removeWorktree } from "./worktree_removal.js";
import {
  commitRecord,
  createWorktree,
  RUNTIME_FILES,
  repoSourceProblem,
  resolveRepos,
  worktreeIsDirty,
  writeCodeWorkspace,
  writeWorkspaceGitignore,
} from "./worktrees.js";

// A WorkspaceError so an SDK caller of createWorkspace({ live: true }) catches it with the rest (SW-761);
// the adapters test for this class before WorkspaceError, so they still exit without reprinting.
/**
 * A fatal path whose `[err] …` line has already gone through the reporter.
 *
 * It replaces the `error(msg); process.exit(1)` pairs this code ended on when
 * it was a CLI command — a library cannot end the process, and re-throwing a
 * plain `SandboxError` would make `main.ts`'s handler print the same line
 * again. The two argv adapters catch it and exit 1 in silence.
 */
export class WorkspaceInitError extends WorkspaceError {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceInitError";
  }
}

/** Emit the `[err]` line, then abort the run. */
function fail(message: string): never {
  error(message);
  throw new WorkspaceInitError(message);
}

/**
 * Options for {@link initWorkspace} that a library can't decide for itself.
 * Every field is optional.
 *
 * @example
 * ```ts
 * import {
 *   initWorkspace,
 *   resolveWorkspaceDir,
 *   type InitWorkspaceOptions,
 * } from "werkmeister-core/sdk";
 *
 * const opts: InitWorkspaceOptions = { build: false };
 * const { containers } = await initWorkspace({}, await resolveWorkspaceDir("my-workspace"), opts);
 * console.log(containers ? "compose.yml written" : "no free slot");
 * ```
 */
export interface InitWorkspaceOptions {
  /**
   * Reads a task title from stdin, used only when no task was given or
   * configured. Leave it unset in a server or MCP process, so stdin is never
   * touched.
   */
  readStdinTask?: () => string;
  /**
   * Discard instead of stopping: repo worktrees dropped from `workspace.yml`
   * are removed even when they have uncommitted changes, and a
   * `<user>/<workspace>` branch already on origin is deleted instead of
   * blocking creation.
   */
  force?: boolean;
  /** An issue already fetched from the tracker; written to `.werkmeister/issue.md` before the context layer is written. */
  issue?: IssueSnapshot;
  /**
   * False skips building the images. Otherwise the images are built and the
   * containers created (not started); on a throwaway root those containers
   * outlive it on the real docker daemon, holding a slot.
   */
  build?: boolean;
  /** Skip the no-slot banner: `workspace new` prints its own next step after it. */
  quietNoSlot?: boolean;
  // SW-1282: one fetch per repo per create.
  /** `workspace new`'s preflight just fetched each code repo: init resolves bases without fetching again. */
  sourcesFetched?: boolean;
}

/**
 * Write the issue copy when one is handed over or a refresh is asked for, then
 * return what the strategy renders. A failed refresh throws before writing, so
 * the old copy survives.
 */
export async function resolveIssueCopy(
  root: string,
  issueId: string,
  opts: { issue?: IssueSnapshot; refresh?: boolean; project?: string },
): Promise<IssueRef | null> {
  if (opts.issue) {
    writeIssueCopy(root, opts.issue);
  } else if (opts.refresh) {
    if (!issueId) throw new WorkspaceInitError("--refresh-issue: this workspace has no issue_id.");
    try {
      const tracker = issueTracker({ project: opts.project, text: issueId });
      writeIssueCopy(root, await fetchIssueSnapshot(issueId, undefined, tracker));
    } catch (e) {
      if (e instanceof IssueFetchError)
        throw new WorkspaceInitError(
          `${e.message}; run \`werkmeister infra connect\` to check the issue tracker.`,
        );
      throw e;
    }
  }
  return readIssueRef(root, issueId, opts.project);
}
/** Thrown by {@link findWorkspaceRoot}; the CLI's print paths and
 *  `init-workspace` adapter catch it and print the (pre-rendered) message.
 *  A `WorkspaceError`, so an SDK caller of `initWorkspace` catches it with the SDK's classes. */
export class WorkspaceRootError extends WorkspaceError {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceRootError";
  }
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Current username: env-driven, with an os.userInfo() fallback. */
function getuser(): string {
  for (const name of ["LOGNAME", "USER", "LNAME", "USERNAME"]) {
    const v = process.env[name];
    if (v) return v;
  }
  return os.userInfo().username;
}
// ---------------------------------------------------------------------------
// Input resolution (CLI flag > env var > config file > default).
// ---------------------------------------------------------------------------

// Config fields persisted as a real YAML list rather than a comma-joined string.
const _LIST_VALUED_FIELDS = new Set<string>(["labels", "group"]);

/** Comma-separated string -> trimmed, non-empty list items. */
function splitMultiValue(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s);
}

/**
 * True if a workspace config file exists (any search-order name, or an explicit
 * --config / WERKMEISTER_WORKSPACE_CONFIG override that resolves).
 */
function hasWorkspaceConfig(workspaceRoot: string, override: string | null): boolean {
  if (override && fs.existsSync(expandUserPath(override))) {
    return true;
  }
  const envOverride = envVar("WORKSPACE_CONFIG");
  if (envOverride && fs.existsSync(expandUserPath(envOverride))) {
    return true;
  }
  const dir = dotDir(workspaceRoot);
  return _WORKSPACE_CONFIG_NAMES.some((name) => fs.existsSync(path.join(dir, name)));
}

/**
 * SW-1730: stop on `env_vars` in a config file that is not the workspace's own. It can hold a secret and
 * workspace.yml is committed and pushed, so it is neither copied there nor dropped unsaid. Names no value.
 */
function refuseGivenEnvVars(
  workspaceRoot: string,
  override: string | null,
  given: Record<string, unknown>,
): void {
  if (Object.keys(Object(given["env_vars"])).length === 0) return;
  const file = [override, envVar("WORKSPACE_CONFIG")]
    .flatMap((p) => (p ? [expandUserPath(p)] : []))
    .find((p) => fs.existsSync(p));
  const own = _WORKSPACE_CONFIG_NAMES
    .map((name) => path.join(dotDir(workspaceRoot), name))
    .filter((p) => fs.existsSync(p));
  if (!file || own.some((p) => fs.realpathSync(p) === fs.realpathSync(file))) return;
  fail(
    `${file} sets env_vars, which init does not copy into the workspace. Take it out of that file, then: ` +
      "put a secret in ~/.werkmeister/secrets.env, which is never committed (a service gets the keys its registry " +
      "entry lists under secrets:). A value that is not secret can go under env_vars: in the workspace's " +
      ".werkmeister/workspace.yml, but that file is committed and pushed.",
  );
}

// No schema modeline or `$schema` key: the repo is private, so a GitHub URL
// 404s in the editor, and either one outranks the local `yaml.schemas`
// mapping `werkmeister machine setup` writes (machine_setup.ts :: syncEditorSchemas).
const _WORKSPACE_CONFIG_HEADER =
  "# AUTO-GENERATED — durable source of truth for workspace inputs.\n" +
  "# Tool:    werkmeister workspace init\n" +
  "# Source:  src/commands/init_workspace.ts :: _write_workspace_config\n" +
  "# Edit:    Hand-edit `feature`, `repos`, `services`, `issue_id`, `task`,\n" +
  "#          `test_path`, `description`, `labels`, or `starting_prompt` below; rerun\n" +
  "#          `werkmeister workspace init` to propagate changes into\n" +
  `#          AGENTS.md / CLAUDE.md / .env / ${COMPOSE_FILE} / .werkmeister/*.\n` +
  "#          Adding/removing a repo here reconciles git worktrees on rerun;\n" +
  "#          removing a repo with uncommitted edits needs `--force`.\n" +
  "#          Optional `standards_override: {add: [...], remove: [...]}` tunes\n" +
  "#          the AGENTS.md Standards routing block (docs/jit-context-system.md).\n" +
  "#          To register a brand-new service, edit\n" +
  "#          ~/.werkmeister/services.yaml instead.\n" +
  "# Format:  YAML — line comments (`#`) are supported. The loader also\n" +
  "#          accepts legacy JSONC and JSON for back-compat.\n";

/**
 * Persist resolved inputs to `<workspace>/.werkmeister/workspace.yml`. Preserves
 * unmanaged keys, skips a no-op write, and migrates legacy workspace.yaml /
 * .jsonc / .json to workspace.yml.
 *
 * Keys are sorted and multi-line strings are block-styled, so a rerun that
 * changes nothing produces a byte-identical file.
 */
export function writeWorkspaceConfig(
  workspaceRoot: string,
  resolved: Record<string, string>,
  {
    runId = false,
    standardsOverride,
    devLinks,
  }: { runId?: boolean; standardsOverride?: unknown; devLinks?: unknown } = {},
): void {
  if (Object.keys(resolved).length === 0) {
    return;
  }
  const sandboxDir = dotDir(workspaceRoot);
  const target = path.join(sandboxDir, _WORKSPACE_CONFIG_NAMES[0]);
  const legacies = _WORKSPACE_CONFIG_NAMES.slice(1).map((name) => path.join(sandboxDir, name));

  let existing: Record<string, any> = {};
  for (const source of [target, ...legacies]) {
    if (fs.existsSync(source) && fs.statSync(source).isFile()) {
      try {
        const data = loadWorkspaceConfig(source);
        if (typeof data === "object" && data !== null && !Array.isArray(data)) {
          existing = data;
          break;
        }
      } catch {
        // malformed → fall through to fresh write
      }
    }
  }
  // Drop the legacy `_generator` key — its job is now done by the header comment —
  // and the old `$schema` URL (see _WORKSPACE_CONFIG_HEADER).
  delete existing["_generator"];
  delete existing["$schema"];
  const merged: Record<string, any> = { ...existing };
  for (const [, , field] of _INPUT_FIELDS) {
    if (field in resolved) {
      let value: string | string[] | boolean = resolved[field];
      if (_LIST_VALUED_FIELDS.has(field) && typeof value === "string") {
        value = splitMultiValue(value);
      }
      // A real YAML boolean, so workspace.schema.json's `type: boolean` holds.
      if (field === "autonomous" || field === "auto_stop") value = value === "true";
      // The create form sends an unticked auto_stop as false; writing it would
      // override the autonomous default (SW-39), so only an existing key is turned off.
      if (field === "auto_stop" && value === false && !(field in existing)) continue;
      merged[field] = value;
    }
  }
  // The run's id on its metrics events (SW-1140): made once by init, kept by every rerun. Not
  // from migrate, which writes other workspaces' files: theirs come from their own next init.
  if (runId) merged["run_id"] ??= randomUUID();
  if (standardsOverride !== undefined) merged["standards_override"] = standardsOverride;
  if (devLinks !== undefined) merged["dev_links"] = devLinks;
  const body = YAML.stringify(merged, { sortMapEntries: true, blockQuote: "literal" });
  const serialized = _WORKSPACE_CONFIG_HEADER + body;
  if (fs.existsSync(target) && fs.readFileSync(target, "utf8") === serialized) {
    return; // no-op write — same content
  }
  fs.mkdirSync(sandboxDir, { recursive: true });
  fs.writeFileSync(target, serialized);
  success(`Persisted inputs to ${target}`);
  for (const legacy of legacies) {
    if (fs.existsSync(legacy)) {
      fs.unlinkSync(legacy);
      info(`Removed legacy ${path.basename(legacy)} (superseded by workspace.yml)`);
    }
  }
}

// A workspace directory / feature slug: lowercase, hyphen-separated.
const _SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** `<issue slug>-<feature>`, or the feature alone. `issueSlug` is the tracker's slug of the ref. */
export function buildWorkspaceName(feature: string, issueSlug: string | null): string {
  const featureSlug = (feature || "").trim().toLowerCase();
  const prefix = (issueSlug || "").trim().toLowerCase();
  // SW-370: a feature that already carries the slug is used as is, not doubled.
  const carriesPrefix = featureSlug === prefix || featureSlug.startsWith(`${prefix}-`);
  return prefix && !carriesPrefix ? `${prefix}-${featureSlug}` : featureSlug;
}

export function buildBranchName(username: string, workspaceName: string): string {
  return `${username}/${workspaceName}`;
}

// ---------------------------------------------------------------------------
// Path resolution
// ---------------------------------------------------------------------------

function resolveReposRoot(): string {
  return getReposRoot();
}

function resolveWorkspacesRoot(): string {
  const configured = loadPaths()["workspaces_root"];
  if (configured) {
    return path.resolve(expandUser(configured));
  }
  return path.resolve(path.join(os.homedir(), "workspace"));
}

// ---------------------------------------------------------------------------
// Git worktree creation
// ---------------------------------------------------------------------------

function createWorkspaceRoot(workspaceDir: string, branch: string, force: boolean): void {
  const reposRoot = resolveReposRoot();
  const want = recordRepoSlug(reposRoot);
  const rootRepoSrc = recordCheckout(reposRoot, want);

  // SW-1309: a plain folder has no record branch: pr open can't commit, close-out deleted its outputs.
  if (!fs.existsSync(path.join(rootRepoSrc, ".git"))) {
    fail(
      `No workspace repo clone at ${rootRepoSrc}: a workspace root is a worktree of it, ` +
        "holding the run's record branch. Run `werkmeister machine setup` (it clones the configured workspace repo)" +
        (want ? `, or \`git clone ${workspaceRepoUrl(want)} ${rootRepoSrc}\`` : "") +
        ", then rerun.",
    );
  }

  info(`Workspace:  ${workspaceDir}`);
  info(`Branch:     ${branch}`);

  // SW-205: the record branch pushes to this checkout's origin, so it must be
  // the configured repo — the same default `werkmeister machine setup` clones from.
  const origin = want ? originMismatch(rootRepoSrc, workspaceRepoUrl(want)) : null;
  if (origin !== null) {
    // Setup offers to repoint only the old clone.
    const fix =
      path.basename(rootRepoSrc) === OLD_RECORD_CLONE
        ? "Run `werkmeister machine setup` to repoint it"
        : `To fix it: ${originFix(rootRepoSrc, origin, workspaceRepoUrl(want))}`;
    fail(
      `${rootRepoSrc}'s origin is ${origin || "unset"}, but the configured workspace repo is ` +
        `${want} — this workspace's record would push to the wrong repo. ${fix}, then rerun.`,
    );
  }
  try {
    createWorktree(rootRepoSrc, workspaceDir, branch, { force });
  } catch (exc) {
    fail(`Failed to create workspace root worktree: ${(exc as Error).message}`);
  }
  // A new workspace's repos live here; its presence is what picks the layout (workspace_layout.ts).
  fs.mkdirSync(path.join(workspaceDir, REPOS_DIR), { recursive: true });
  success(`Created workspace root (worktree of ${path.basename(rootRepoSrc)}) at ${workspaceDir}`);
}

function commitWorkspaceState(workspaceDir: string, workspaceName: string): void {
  if (commitRecord(workspaceDir, `chore: initialize workspace ${workspaceName}`)) {
    success("Committed initial workspace state (branch not pushed — push when ready).");
  }
}
/** SW-196: render from the fragments on disk, not whatever the last manual `registry sync` left. */
// ponytail: reads each main checkout's working tree, not origin/main; a checkout behind origin renders stale text.
function refreshRegistry(): void {
  for (const step of syncRegistry({ generatedOnly: true })) {
    if (!step.ok) warn(`Registry not refreshed: ${step.detail}`);
    else if (step.detail.startsWith("generated")) info(`Registry: ${step.detail}`);
  }
}

async function selectRepos(
  reposValue: string | null | undefined,
  servicesValue: string | null | undefined,
): Promise<string[]> {
  const servicesConfig = loadServices();
  // `reposValue` already reflects CLI/env/config *and* any wizard answer (both
  // land in the resolved inputs), so repos chosen interactively take effect.
  const [resolvedRepos, services, unknown] = resolveRepos(
    reposValue ?? null,
    servicesValue ?? null,
    servicesConfig,
  );
  // Before the unknown check: a service of a repo that is off is not in the registry either.
  const off = [...disabledRepos()]
    .filter(([repo, own]) => resolvedRepos.includes(repo) || unknown.some((s) => own.includes(s)))
    .map(([repo]) => repo);
  if (off.length) {
    const [are, them, names] =
      off.length > 1 ? ["are", "them", "their names"] : ["is", "it", "its name"];
    fail(
      `${off.join(", ")} ${are} off on this machine, so no workspace was created. To turn ${them} on, ` +
        `tick ${them} in \`werkmeister machine setup\`, or delete ${names} from disabled_fragments in ` +
        `${servicesLocalYamlPath()}, then rerun.`,
    );
  }
  if (unknown.length) {
    fail(
      `Unknown service(s): ${unknown.join(", ")}. ` +
        "See `werkmeister feature services` / config/services.yaml.",
    );
  }

  // Services left after the unknown check are all runnable; image-only ones need no repo.
  if (!resolvedRepos.length && !services.length) {
    // On a TTY the wizard already offered services + repos; a non-TTY run had
    // only flags/config. Either way, nothing selected means nothing to create.
    fail(
      "No repos selected. Choose at least one service or repo in the wizard, " +
        "or pass --services svc1,svc2 / --repos r1,r2.",
    );
  }

  return resolvedRepos;
}
// ---------------------------------------------------------------------------
// Workspace detection
// ---------------------------------------------------------------------------

/** Resolve the feature-workspace directory containing the current invocation. */
export function findWorkspaceRoot(): string {
  const cwd = path.resolve(process.cwd());

  const workspace = workspaceUnder(cwd, candidateWorkspaceRoots());
  if (workspace !== null) {
    return workspace;
  }

  const byManifest = findWorkspaceByManifest(cwd);
  if (byManifest !== null) {
    return byManifest;
  }

  for (const directory of [cwd, ...ancestors(cwd)]) {
    if (fs.existsSync(path.join(directory, ".git"))) {
      return path.dirname(directory);
    }
  }

  const rootsDisplay = candidateWorkspaceRoots().join(", ");
  throw new WorkspaceRootError(
    `${Colors.RED}[err]  Not inside a workspace (checked: ` +
      `${rootsDisplay}) and no parent \`.git\` directory found.\n` +
      "       The workspaces root comes from ~/.werkmeister/config.yaml — run " +
      "`werkmeister machine config --write` to set it (or `werkmeister machine config --check` to verify)." +
      Colors.RESET,
  );
}

/** Path.parents equivalent: ancestor directories from immediate parent up to root. */
function ancestors(p: string): string[] {
  const result: string[] = [];
  let cur = p;
  while (true) {
    const parent = path.dirname(cur);
    if (parent === cur) {
      break;
    }
    result.push(parent);
    cur = parent;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Repo discovery
// ---------------------------------------------------------------------------

/** Return the current branch name, or the short commit hash if detached. */
function getBranch(p: string): string {
  const result = procRun(["git", "-C", p, "branch", "--show-current"], { capture: true });
  const branch = result.stdout.trim();
  if (branch) {
    return branch;
  }
  const result2 = procRun(["git", "-C", p, "rev-parse", "--short", "HEAD"], { capture: true });
  return result2.stdout.trim() || "unknown";
}

/** (dir_name, branch) for every immediate subdir that is a git repo/worktree, sorted. */
export function discoverRepos(workspaceRoot: string): Array<[string, string]> {
  return repoDirs(workspaceRoot).map((d) => [path.basename(d), getBranch(d)]);
}

// ---------------------------------------------------------------------------
// Repo-worktree reconciliation
// ---------------------------------------------------------------------------

/** Branch every nested worktree should sit on: `<user>/<workspace>`. */
function workspaceBranch(workspaceRoot: string): string {
  if (fs.existsSync(path.join(workspaceRoot, ".git"))) {
    const branch = getBranch(workspaceRoot);
    if (branch && branch !== "unknown") {
      return branch;
    }
  }
  return `${getuser()}/${path.basename(workspaceRoot)}`;
}

/**
 * Refuse before anything is made: a name outside repos_root, then each of *toCreate* that is missing,
 * not git, has no `origin` or no base ref (SW-927). This is the create's one fetch of each (SW-1282).
 */
function checkRepoSources(
  reposRoot: string,
  names: string[],
  toCreate: string[],
  fetch = true,
): void {
  // A `../` name would add a worktree and branch in a repo outside repos_root.
  const escaping = names.filter((r) => path.basename(r) !== r || r === "." || r === "..");
  if (escaping.length)
    fail(`Repo name(s) must be a folder directly under ${reposRoot}: ${escaping.join(", ")}.`);
  const missingSrc = toCreate.filter((r) => !isDir(path.join(reposRoot, r)));
  if (missingSrc.length) {
    fail(
      `Source repo(s) not found under ${reposRoot}: ${missingSrc.join(", ")}. ` +
        "Clone them there (or fix `repos` in .werkmeister/workspace.yml) and rerun.",
    );
  }
  const problems = toCreate.flatMap(
    (r) => repoSourceProblem(path.join(reposRoot, r), { fetch }) ?? [],
  );
  if (problems.length) fail(`Cannot make a worktree of:\n${problems.join("\n")}`);
}

/** Create missing repo worktrees and remove ones no longer desired. */
async function reconcileWorktrees(
  workspaceRoot: string,
  desiredRepos: string[],
  force: boolean,
  sourcesFetched = false,
): Promise<void> {
  const reposRoot = getReposRoot();
  const records = recordCloneNames(loadWorkspaceRepo());
  const desired = desiredRepos.filter((r) => !records.includes(r));
  const desiredSet = new Set(desired);
  const present = new Set(discoverRepos(workspaceRoot).map(([name]) => name));

  const toCreate = desired.filter((r) => !present.has(r));
  const toRemove = [...present].filter((r) => !desiredSet.has(r)).sort();

  checkRepoSources(reposRoot, desired, toCreate, !sourcesFetched);

  // Pre-flight: a dirty removal aborts the whole run without changes.
  if (toRemove.length && !force) {
    const dirty = toRemove.filter((r) => worktreeIsDirty(repoDir(workspaceRoot, r)));
    if (dirty.length) {
      fail(
        `Refusing to remove worktree(s) with uncommitted changes: ${dirty.join(", ")}. ` +
          "Commit or stash them, or rerun with --force to discard them.",
      );
    }
  }

  if (!toCreate.length && !toRemove.length) {
    return;
  }

  const branch = workspaceBranch(workspaceRoot);

  for (const repo of toRemove) {
    const [ok, message] = await removeWorktree(
      workspaceRoot,
      path.join(reposRoot, repo),
      repoDir(workspaceRoot, repo),
      branch,
    );
    if (ok) {
      success(`Removed worktree '${repo}' (no longer in workspace.yml).`);
      if (message) {
        warn(message);
      }
    } else {
      fail(`Could not remove worktree '${repo}': ${message}`);
    }
  }

  const created: Array<[string, string]> = []; // [dest, src]
  try {
    for (const repo of toCreate) {
      const src = path.join(reposRoot, repo);
      const dest = repoDir(workspaceRoot, repo);
      // checkRepoSources above (or create's preflight) has fetched src.
      createWorktree(src, dest, branch, { force, fetch: false });
      created.push([dest, src]);
    }
  } catch (exc) {
    const message = `Failed to create worktree: ${(exc as Error).message}`;
    error(message);
    warn("Rolling back worktrees created this run...");
    for (const [dest, src] of [...created].reverse()) {
      const [ok, why] = await removeWorktree(workspaceRoot, src, dest, branch);
      if (!ok) warn(`Could not remove worktree '${path.basename(dest)}': ${why}`);
    }
    // Not `fail()`: the rollback's own warnings belong between the `[err]` line
    // and the abort, exactly as they printed before.
    throw new WorkspaceInitError(message);
  }

  if (toCreate.length || toRemove.length) {
    success(`Worktrees reconciled (+${toCreate.length} / -${toRemove.length}).`);
  }
}

// ---------------------------------------------------------------------------
// Task description helpers
// ---------------------------------------------------------------------------

/**
 * Resolve the task title: `--task` > the caller's stdin reader > a hint derived
 * from the workspace slug.
 *
 * Reading fd 0 is the CLI's affordance (`echo "…" | werkmeister workspace init`),
 * so only the CLI supplies a reader. In-process fd 0 belongs to the host — for
 * `werkmeister internal dashboard` it is the JSON-RPC channel — and must not be read.
 */
function resolveTask(
  argsTask: string | null | undefined,
  workspaceName: string,
  readStdinTask?: () => string,
): [string, Record<string, string>] {
  if (argsTask) {
    return [argsTask.trim(), {}];
  }

  const piped = readStdinTask?.().trim();
  if (piped) {
    return [piped, {}];
  }

  return [slugToTask(workspaceName), {}];
}

// ---------------------------------------------------------------------------
// Werkmeister config loading
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Log a warning/info message about the instructions file about to be replaced. */
function warnIfExisting(file: string): void {
  if (!fs.existsSync(file)) {
    return;
  }
  const existing = fs.readFileSync(file, "utf8");
  if (existing.includes("## Layout")) {
    warn(`${path.basename(file)} already initialised — overwriting with fresh content.`);
  } else {
    info(`Replacing stub ${path.basename(file)} with full workspace context.`);
  }
}

/** Log the resolved task title and any parsed workspace metadata. */
function logMeta(task: string, meta: Record<string, string>): void {
  info(`Task: ${task}`);
  for (const [key, label] of [
    ["FEATURE", "Feature"],
    ["SERVICES", "Services"],
    ["ISSUE_ID", "Issue"],
    ["TEST_PATH", "Test path"],
  ] as Array<[string, string]>) {
    const value = meta[key];
    if (value) {
      info(`  ${(label + ":").padEnd(10)} ${value}`);
    }
  }
}

// `workspaceRootOverride` is how `werkmeister workspace new` hands over the
// directory it just created: everything below resolves paths from the root, not
// the cwd, so it runs in-process instead of re-execing the CLI in the new folder.
/**
 * Does what `werkmeister workspace init` does: brings an existing workspace in
 * line with its `.werkmeister/workspace.yml`. It saves the resolved inputs,
 * refreshes the issue copy when asked, adds or removes repo worktrees,
 * rewrites the context layer (`AGENTS.md` and the rest), mints the
 * workspace's daemon token, generates `compose.yml` with a port slot, and
 * builds the images. Runs in-process; it shells out to git and docker and does
 * not call the werkmeister daemon. Progress is printed through the werkmeister
 * reporter.
 *
 * @param args - Inputs that override `workspace.yml`, keyed as in that file:
 *   `feature`, `work_type`, `context_strategy`, `harness`, `repos`,
 *   `services`, `issue_id`, `project`, `test_path`, `description`, `task`,
 *   `starting_prompt`, `labels`, `group`, `autonomous`, `model` and
 *   `auto_stop`. Also `config_file` (another config file to read),
 *   `refresh_issue` (re-fetch the issue copy), `force`, and `prune_context`
 *   (delete a previous strategy's files git can restore). Pass `{}` to use
 *   the workspace's own config.
 * @param workspaceRootOverride - The workspace folder. Omit it to find the
 *   workspace from the current directory.
 * @param opts - See {@link InitWorkspaceOptions}.
 * @returns `containers`: false when the workspace names a feature but no port
 *   slot was free, so `compose.yml` was not generated.
 * @throws {@link WorkspaceError} when init stops on a problem (no
 *   `workspace.yml` and no `feature`, a bad input, an issue that can't be
 *   fetched, a worktree with uncommitted changes). The message has already
 *   been printed through the reporter. Also a `WorkspaceError`, not yet
 *   printed, when no root is given and the current directory isn't inside a
 *   workspace. {@link SandboxError} with
 *   code `UNKNOWN_CONTEXT_STRATEGY` or `UNKNOWN_HARNESS` for an unknown
 *   `context_strategy` or `harness`.
 *
 * @example
 * ```ts
 * import { initWorkspace, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const dir = await resolveWorkspaceDir("my-workspace");
 * const { containers } = await initWorkspace({ refresh_issue: true }, dir);
 * if (!containers) console.log("No free slot: compose.yml was not generated.");
 * ```
 */
export async function initWorkspace(
  args: Record<string, unknown>,
  workspaceRootOverride?: string,
  opts: InitWorkspaceOptions = {},
): Promise<{
  /** False when the workspace names a feature but no slot was free, so compose.yml was not generated. */
  containers: boolean;
}> {
  // A WorkspaceRootError propagates: printing its (already rendered) message and choosing an exit status is the CLI's job.
  const root = workspaceRootOverride ?? findWorkspaceRoot();
  return timed("workspace.init", root, () => initWorkspaceUntimed(args, root, opts));
}

async function initWorkspaceUntimed(
  args: Record<string, unknown>,
  workspaceRoot: string,
  opts: InitWorkspaceOptions = {},
): Promise<{ containers: boolean }> {
  const workspaceName = path.basename(workspaceRoot);
  info(`Workspace root: ${workspaceRoot}`);
  refreshRegistry();

  // 2. Resolve generic inputs from the config file (CLI flag > WERKMEISTER_* env >
  //    .werkmeister/workspace.yml > existing .env).
  const inputs = resolveInputs(args, workspaceRoot);
  // The layer this run writes, validated before 2a persists it.
  const strategy = strategyById(parseStrategyId(inputs["context_strategy"]));
  parseHarnessId(inputs["harness"]);
  const hasConfig = hasWorkspaceConfig(
    workspaceRoot,
    (args["config_file"] as string | null) ?? null,
  );
  if (!hasConfig && !inputs["feature"]) {
    fail(
      "No .werkmeister/workspace.yml found and no --feature given. " +
        "Run `werkmeister workspace new <name>` to create and initialise a workspace, " +
        "then rerun `werkmeister workspace init` from inside it to reconcile changes.",
    );
  }

  const override = (args["config_file"] as string | null) ?? null;
  const given = loadConfigFile(workspaceRoot, override, true);
  refuseGivenEnvVars(workspaceRoot, override, given);

  // SW-577: say which model a new workspace, or an old one that recorded none, now runs.
  resolveModelInput(inputs);
  if (inputs["model"] && !readModel(workspaceRoot)) {
    const given = String(args["model"] || envVar("MODEL") || "").trim();
    const why = !given
      ? ` (${modelTiers().defaultTier} tier, default)`
      : given !== inputs["model"]
        ? ` (${given} tier)`
        : "";
    info(`Model: ${inputs["model"]}${why}`);
  }
  // 2a. Persist resolved inputs to .werkmeister/workspace.yml BEFORE writing any
  // other file — the durable source of truth. A no-op when unchanged.
  // SW-1711, SW-1730: every reader of these two, this run's context layer and compose.yml included, takes them from
  // the saved file, so ones given in --config or WERKMEISTER_WORKSPACE_CONFIG are saved too.
  writeWorkspaceConfig(workspaceRoot, inputs, {
    runId: true,
    standardsOverride: given["standards_override"],
    devLinks: given["dev_links"] ?? undefined, // an empty `dev_links:` line is null
  });

  // 2b. The issue copy (.werkmeister/issue.md): handed over at creation, refreshed on request, else read back.
  const project = inputs["project"] ?? "";
  const issueId = inputs["issue_id"]
    ? (issueTrackerOrNull({ project, text: inputs["issue_id"] })?.parseRef(inputs["issue_id"]) ??
      inputs["issue_id"])
    : "";
  let issue: IssueRef | null;
  try {
    issue = await resolveIssueCopy(workspaceRoot, issueId, {
      issue: opts.issue,
      refresh: Boolean(args["refresh_issue"]),
      project,
    });
  } catch (e) {
    if (e instanceof WorkspaceInitError) fail(e.message);
    throw e;
  }

  // 3. Reconcile repo worktrees against workspace.yml. Gated on `repos` being
  //    declared. Desired set = union(repos, repos owning `services`).
  if (inputs["repos"]) {
    // SW-936: with each worktree's branch fragment over the registry, as compose generation reads it.
    const [servicesConfig] = loadSandboxServiceConfigs(workspaceRoot);
    const [desiredRepos, , unknown] = resolveRepos(
      inputs["repos"],
      inputs["services"],
      servicesConfig,
    );
    if (unknown.length) {
      warn(`Unknown service(s) in workspace.yml (no owning repo): ${unknown.join(", ")}`);
    }
    await reconcileWorktrees(
      workspaceRoot,
      desiredRepos,
      Boolean(args["force"]),
      Boolean(opts.sourcesFetched),
    );
  }

  // SW-1077: after the worktrees (a repo's workflow lives in one), before .env and bin/ (SW-1071 UAT scenario 3).
  if (strategy.id === "icm") {
    try {
      templateFor(inputs["work_type"] ?? "", workspaceRoot);
      // SW-190: so a bad service `stages:` entry fails here too, not after .env is written.
      workspaceStageText(
        repoDirs(workspaceRoot).map((d) => path.basename(d)),
        (inputs["services"] ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        workspaceRoot,
      );
    } catch (e) {
      // WorkflowError is a SandboxError too.
      if (e instanceof SandboxError) fail(e.message);
      throw e;
    }
  }

  // 4. Check if the instructions file already exists (or, before SW-1231, CLAUDE.md held it)
  const instructionsPath = [harnessLayoutFor(workspaceRoot).instructionsFile, "CLAUDE.md"]
    .map((f) => path.join(workspaceRoot, f))
    .find((p) => fs.existsSync(p));
  if (instructionsPath) warnIfExisting(instructionsPath);

  // 5. Discover repos (reflecting the reconciled set)
  info("Scanning for git repos...");
  const repos = discoverRepos(workspaceRoot);
  if (!repos.length) {
    warn("No git repos found in workspace. AGENTS.md will have an empty layout.");
  } else {
    for (const [name, branch] of repos) {
      info(`  ${repoRel(workspaceRoot, name)}/ → ${branch}`);
    }
    const repoNames = repos.map(([name]) => name);
    writeWorkspaceGitignore(workspaceRoot, repoNames);
    writeCodeWorkspace(workspaceRoot, repoNames);
  }

  const [task, meta] = resolveTask(inputs["task"], workspaceName, opts.readStdinTask);

  // Resolved inputs win over anything the VK lookup populated.
  const _INPUT_TO_META: Record<string, string> = {
    feature: "FEATURE",
    services: "SERVICES",
    issue_id: "ISSUE_ID",
    test_path: "TEST_PATH",
    description: "DESCRIPTION",
  };
  for (const [inputKey, metaKey] of Object.entries(_INPUT_TO_META)) {
    if (inputKey in inputs) {
      meta[metaKey] = inputs[inputKey];
    }
  }

  logMeta(task, meta);

  // 5a. Seed workspace metadata into .env before the strategy writes settings:
  //     the allow rules read FEATURE/SERVICES from it, and rules computed without
  //     them are what `up` would append to the record later (SW-144).
  const envPath = path.join(workspaceRoot, ".env");
  seedWorkspaceMetadataEnv(envPath, meta);
  success(`Wrote ${envPath}`);
  success(`Wrote ${writeTempHomeWrapper(workspaceRoot)}`);
  success(`Wrote ${writeFixtureWrapper(workspaceRoot)}`);
  const probe = writePermissionProbe(workspaceRoot);
  if (probe) success(`Wrote ${probe}`);
  // pr-rules.md redirects `pr open` and `pr gate` here, and a shell redirect makes no folder (SW-1091).
  fs.mkdirSync(logsDir(workspaceRoot), { recursive: true });
  // Before the strategy: the cursor harness writes the token into .cursor/mcp.json.
  mintWorkspaceToken(workspaceName, workspaceRoot);
  success(`Workspace token: ${path.relative(workspaceRoot, workspaceTokenFile(workspaceRoot))}`);

  // 5b–6c. The context layer — AGENTS.md and everything the agent reads
  // beside it — belongs to the workspace's strategy (docs/context-strategies.md).
  const rerun = instructionsPath !== undefined;
  strategy.init({
    workspaceRoot,
    workspaceName,
    repos,
    task,
    meta,
    inputs,
    configOverride: (args["config"] as string | null) ?? null,
    issue,
    isCreate: Boolean(opts.issue),
  });

  // The config field read at the top of this run is already the new value when
  // the user just edited workspace.yml — there is no reliable "previous
  // strategy" to compare against. Instead, check every OTHER registered
  // strategy for paths it left behind that the active one does not also own.
  for (const id of STRATEGY_IDS) {
    if (id === strategy.id) continue;
    reportLeftovers(workspaceRoot, strategyById(id), strategy, Boolean(args["prune_context"]));
  }
  // SW-1244: the scripts written above are tracked too; left out, a run swept them into its own commit.
  if (rerun)
    recordRegeneratedContracts(workspaceRoot, [
      ...strategy.ownedPaths(),
      ...workspaceScripts(workspaceRoot),
    ]);

  // 6d needs the present archetypes whichever strategy ran. From the machine registry only, not the
  // branch overlay: .mcp.json picks which machine MCP servers load, as allow rules pick commands (SW-845).
  const [servicesConfig, reposConfig] = loadSandboxServiceConfigs();
  const archetypes = loadArchetypes();
  const present = presentArchetypes(repos, meta, servicesConfig, reposConfig, archetypes);

  // 6d. MCP enablement: union the present archetypes' mcp_servers into .mcp.json.
  const mcpDefinitions = loadMcpServers();
  for (const err of validateArchetypeMcpServers(archetypes, mcpDefinitions)) {
    warn(err);
  }
  // Only when non-empty: substituting "" would write an X-Werkmeister-Feature header
  // that silently resolves to no feature, where a literal `${FEATURE}` left in
  // the file makes the misconfiguration visible.
  const mcpFeature = (meta["FEATURE"] ?? "").trim();
  const browserPath = installedBrowserPath();
  const mcpPath = writeWorkspaceMcp(
    workspaceRoot,
    resolveWorkspaceMcpServers(present, archetypes),
    mcpDefinitions,
    {
      ...(mcpFeature ? { FEATURE: mcpFeature } : {}),
      // stable is the server's own default: it looks for an installed Chrome.
      WERKMEISTER_BROWSER_ARG: browserPath ? `--executablePath=${browserPath}` : "--channel=stable",
    },
  );
  if (mcpPath) {
    success(`Wrote ${mcpPath}`);
  }
  // Archetype skills: the same union and lifecycle as .mcp.json, for either strategy (SW-1428).
  for (const err of validateArchetypeSkills(archetypes)) {
    error(err);
  }
  const archetypeSkills = [
    ...new Set(Object.keys(present).flatMap((a) => archetypes[a]?.skills ?? [])),
  ].sort();
  for (const dir of writeArchetypeSkills(workspaceRoot, archetypeSkills)) {
    success(`Wrote ${path.relative(workspaceRoot, dir)}/`);
  }
  // The devcontainer installs and registers Claude Code only; a Codex one waits on SW-384 (SW-483).
  const { id: harnessId, devcontainer } = harnessLayoutFor(workspaceRoot);
  if (devcontainer) {
    const devcontainerPath = writeWorkspaceDevcontainer({
      workspaceName,
      workspaceRoot,
      workspacesRoot: resolveWorkspacesRoot(),
      reposRoot: resolveReposRoot(),
      home: os.homedir(),
      port: daemonPort(),
    });
    success(`Wrote ${path.relative(workspaceRoot, devcontainerPath)}`);
  } else {
    if (removeGeneratedDevcontainer(workspaceRoot)) {
      info(`Removed the generated ${DEVCONTAINER_FILE} (harness: ${harnessId})`);
    }
    info(`No ${DEVCONTAINER_FILE}: the generated one runs Claude Code, not ${harnessId}`);
  }

  // 6e. Plugin-version guard. Never blocks.
  for (const warning of pluginDriftWarnings()) {
    warn(warning);
  }

  // 8. Generate compose.yml, allocate slot, write .werkmeister/werkmeister-context.md
  const feature = (meta["FEATURE"] ?? "").trim();
  let containers = true;
  if (feature) {
    const slot = await generateWorkspaceCompose(
      feature,
      meta["SERVICES"] ?? "",
      workspaceRoot,
      (meta["TEST_PATH"] ?? "").trim(),
      repos.map(([name]) => name),
    );
    containers = slot !== null;
    // SW-929: with every service behind a profile, `up --build --no-start` selects nothing and exits non-zero.
    if (slot !== null && opts.build !== false && !upServices(workspaceRoot).length) {
      info(
        "No local services: skipping the image build (an on-demand service builds when it starts).",
      );
    } else if (slot !== null && opts.build !== false) {
      // 9. Build images (without starting containers)
      info("Building Docker images (--no-start)...");
      // The build is chatty and slow, so a terminal caller watches it live via
      // inherited stdio. An in-process one owns no TTY (its stdout may be an
      // MCP transport), so capture and replay through the reporter instead.
      const live = passthrough();
      const composePath = path.join(workspaceRoot, COMPOSE_FILE);
      ensureSharedVolumes(composePath);
      retireLegacyProject(feature, composePath);
      const result = procRun(
        workspaceComposeArgv(feature, ["up", "--build", "--no-start"], composePath),
        {
          cwd: workspaceRoot,
          ...(live ? { stdio: "inherit" as const } : { capture: true }),
        },
      );
      if (!live) {
        if (result.stdout) raw(result.stdout);
        if (result.stderr) raw(result.stderr, "stderr");
      }
      if (result.status === 0) {
        success("Docker images built successfully.");
      } else {
        warn("docker compose build exited non-zero — images may be incomplete.");
      }
    }
  }

  if (!containers) {
    if (!opts.quietNoSlot)
      warn(
        `Workspace initialised, but the container step did not run: no slot, so ${COMPOSE_FILE} was not (re)generated ` +
          "(see the slot warning above). Free a slot, then run `werkmeister feature up`: it writes " +
          `${COMPOSE_FILE} and the ports; .werkmeister/werkmeister-context.md already has the rest.`,
      );
    return { containers };
  }
  raw(
    `\n${Colors.BOLD}Workspace initialised.${Colors.RESET} ` +
      "Open a new Claude Code session from the workspace root to pick up the context.\n\n",
  );
  return { containers };
}

export const CONTRACTS_CHANGED_NUDGE =
  "`werkmeister workspace init` just regenerated this workspace's contracts (AGENTS.md, CLAUDE.md, CONTEXT.md, `_shared/`, the stage CONTEXT.md files; committed on the record branch as `chore: regenerate workspace contracts`). Re-read AGENTS.md and the current stage's CONTEXT.md before going on: their rules now govern. An instruction the person gave you in chat still wins; if the two conflict, ask.";

/**
 * SW-760: a rerun rewrites the contracts under any live session. Commit them alone on the record
 * branch, so they don't ride along with the agent's next commit, and leave the session a nudge.
 * Only the generated rule files: stage outputs and notes are the agent's.
 */
export function recordRegeneratedContracts(workspaceRoot: string, owned: string[]): boolean {
  const stageContracts = (dir: string) =>
    fs.existsSync(path.join(workspaceRoot, dir))
      ? fs
          .readdirSync(path.join(workspaceRoot, dir))
          .map((s) => path.join(dir, s, "CONTEXT.md"))
          .filter((f) => fs.existsSync(path.join(workspaceRoot, f)))
      : [];
  const paths = owned
    .flatMap((p) => (p === "stages" ? stageContracts(p) : [p]))
    .filter((p) => !p.includes("*") && !p.endsWith("/notes"))
    // Git-ignored, and `git add` fails on an ignored path given by name (SW-1535).
    .filter((p) => !RUNTIME_FILES.includes(p) && !RUNTIME_FILES.includes(`${p}/`))
    .filter((p) => fs.existsSync(path.join(workspaceRoot, p)));
  if (!paths.length || !commitRecord(workspaceRoot, "chore: regenerate workspace contracts", paths))
    return false;
  if (liveSessions(workspaceRoot).length) writeNudge(workspaceRoot, CONTRACTS_CHANGED_NUDGE);
  return true;
}

// ---------------------------------------------------------------------------
// init-workspace hand-off
// ---------------------------------------------------------------------------

/**
 * Run {@link initWorkspace} against the directory just created, with the root
 * handed over explicitly so nothing has to resolve it from a cwd.
 *
 * Returns null on failure, because the caller's "the workspace root exists
 * at …, re-run from there" warning is keyed on it.
 */
async function runInitWorkspace(
  workspaceDir: string,
  featureSlug: string,
  resolved: Record<string, string>,
  opts: InitWorkspaceOptions,
): Promise<{ containers: boolean } | null> {
  info(`Running: werkmeister workspace init (feature: ${featureSlug})`);
  try {
    return await initWorkspace(
      { ...resolved, feature: featureSlug, force: opts.force },
      workspaceDir,
      { ...opts, quietNoSlot: true },
    );
  } catch (exc) {
    // A WorkspaceInitError has already emitted its own `[err]` line — the
    // specific one — so don't restate it as a stringified throw. Anything else
    // arrives unreported. (`initWorkspace`'s two remaining aborts, missing root
    // and missing feature, are unreachable from here: we supply both.)
    if (!(exc instanceof WorkspaceInitError)) {
      error(`init-workspace failed: ${(exc as Error).message}`);
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Workspace creation
// ---------------------------------------------------------------------------

/**
 * Create a workspace from already-resolved inputs and initialise it. Returns
 * the workspace directory.
 *
 * *resolved* is what `resolveInputs` produced — the CLI adds the interactive
 * wizard's answers to it first; `createWorkspace` passes it straight through.
 * This function does not prompt.
 */
export async function provisionWorkspace(
  resolved: Record<string, string>,
  opts: InitWorkspaceOptions = {},
): Promise<string> {
  const feature = (resolved.feature ?? "").trim();
  if (!feature) {
    fail(
      "A feature name is required (pass it as an argument, set it in " +
        "./.werkmeister/workspace.yml, or run interactively).",
    );
  }

  // Validate before creating the worktree or writing workspace.yml below — an
  // unknown value should fail fast rather than leave a half-made workspace.
  parseStrategyId(resolved.context_strategy);
  parseHarnessId(resolved.harness);

  const featureSlug = feature.toLowerCase();
  try {
    const project = projectForIssue(resolved.issue_id ?? "", resolved.project);
    if (project) resolved.project = project.name;
  } catch (e) {
    fail((e as Error).message);
  }
  // The wizard ran after resolveInputs, so normalize its answer here too.
  const tracker = resolved.issue_id
    ? issueTracker({ project: resolved.project, text: resolved.issue_id })
    : null;
  if (tracker) resolved.issue_id = tracker.parseRef(resolved.issue_id) ?? resolved.issue_id;
  const workspaceName = buildWorkspaceName(
    feature,
    tracker ? tracker.slug(resolved.issue_id) : null,
  );
  if (!_SLUG_RE.test(workspaceName)) {
    fail(
      `Workspace name '${workspaceName}' is not a valid slug ` +
        "(expected lowercase letters, digits, and single hyphens).",
    );
  }

  const branch = buildBranchName(os.userInfo().username, workspaceName);
  const workspaceDir = path.join(resolveWorkspacesRoot(), workspaceName);

  // 2. Create the workspace ROOT (a workspace repo worktree) and record the
  //    resolved inputs — including the repo set — in .werkmeister/workspace.yml.
  const fresh = !fs.existsSync(workspaceDir);
  if (!fresh) {
    info(`Workspace already exists: ${workspaceDir} — re-running init-workspace.`);
  } else {
    // SW-577: a tier that can't resolve fails here, before any worktree exists; init records and names it.
    resolveModelInput({ ...resolved });
    refreshRegistry();
    const repos = await selectRepos(resolved.repos, resolved.services);
    resolved.repos = repos.join(",");
    const records = recordCloneNames(loadWorkspaceRepo());
    const codeRepos = repos.filter((r) => !records.includes(r));
    // SW-925: no issue ref or --project decided, so the repos' mapped project does; with none, nothing is recorded, as before.
    if (!resolved.issue_id && !resolved.project) {
      try {
        const mapped = projectForRepos(codeRepos);
        if (mapped) {
          resolved.project = mapped.name;
          info(`Project: ${mapped.name} (mapped from the repos)`);
        }
      } catch (e) {
        fail((e as Error).message);
      }
    }
    checkRepoSources(resolveReposRoot(), codeRepos, codeRepos);
    createWorkspaceRoot(workspaceDir, branch, Boolean(opts.force));
    // A new workspace.yml names its strategy: an absent key reads as jit (pre-field files).
    resolved.context_strategy ||= STRATEGY_IDS[0];
    resolved.harness ||= HARNESS_IDS[0];
    writeWorkspaceConfig(workspaceDir, resolved);
  }

  // 3. init-workspace inside the workspace.
  const init = await runInitWorkspace(workspaceDir, featureSlug, resolved, {
    ...opts,
    sourcesFetched: fresh,
  });
  if (!init) {
    const message =
      "werkmeister workspace init failed. " +
      `The workspace root exists at ${workspaceDir}; ` +
      "re-run `werkmeister workspace init` from there once resolved.";
    warn(message);
    throw new WorkspaceInitError(message);
  }

  // 4. First commit of the workspace state (repo-rooted workspaces only).
  commitWorkspaceState(workspaceDir, workspaceName);

  // 5. Claim the issue last, so a create that failed above leaves it untouched (SW-1320).
  const claimed = await claimIssue(workspaceDir);
  // "already …": another workspace, maybe on another machine, may hold it; "not moved": unclaimed.
  if (/ already | not moved /.test(claimed))
    warn(
      `Issue: ${claimed} — check no other workspace (on any machine) is working on it; move it by hand if it was not moved.`,
    );
  else if (claimed) info(`Issue: ${claimed}`);

  if (!init.containers) {
    warn(
      `Workspace created at ${workspaceDir}, but its containers are not set up: it has no slot (see the slot warning above). ` +
        "Free a slot with `werkmeister feature down <feature>`, then run `werkmeister feature up` there.",
    );
    return workspaceDir;
  }
  raw(
    `\n${Colors.BOLD}Workspace ready.${Colors.RESET} ` +
      `cd ${workspaceDir} and open a Claude Code session from there.\n\n`,
  );
  return workspaceDir;
}
