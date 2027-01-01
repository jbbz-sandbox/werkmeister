/**
 * JIT code-standards resolution — the repo-presence axis of the standards
 * system (docs/jit-context-system.md §4.1).
 *
 * Maps a workspace's repo composition to the set of applicable standards
 * modules:
 *
 *     docs/standards/<key>.md  (frontmatter: domain / applies_to / phase / summary)
 *         ▲ validated against
 *     services.yaml `archetype:` / legacy `standards:` per service,
 *     and `repos.<repo>` `standards` / `standards_remove`
 *         ▼ normalized by lib/archetypes, union over the workspace's repos,
 *           ± workspace.yml `standards_override`
 *     "Standards routing" block in the workspace AGENTS.md  (rendered by claude_md.ts)
 *
 * Modules marked `universal:` are the default set: active unless a repo or a
 * workspace says otherwise (SW-937). Since jit-context-system.md §4.1 this
 * module is a *projection* of the archetype resolution — it never reads a
 * service's raw fields directly.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import MarkdownIt from "markdown-it";
import * as YAML from "yaml";

import { serviceStandards, validateServiceArchetypes } from "./archetypes.js";
import {
  type ArchetypeRegistry,
  dotDir,
  getReposRoot,
  loadArchetypes,
  loadReposConfig,
  loadServices,
  type ReposConfig,
  type ServicesConfig,
} from "./config.js";
import { caseBudget, loadEvalCases } from "./eval_cases.js";
import { escapeRegex, fnmatch } from "./fnmatch.js";
import { loadManifest } from "./gate.js";
import { standardsDirPath, standardsDirProblem } from "./global_config.js";
import { capture, run } from "./proc.js";
import { sharedProjects } from "./projects.js";
import { REGISTRY_DEFAULTS } from "./scaffold.js";
import { repoDirs } from "./workspace_layout.js";
import type { PhaseGate } from "./workspace_prompts.js";

export { fnmatch, repoDirs };

/** A standards module's frontmatter, plus the `path` / `references_dir` the loader adds. */
export interface StandardModule {
  domain?: string;
  summary?: string;
  /** Load order among the always-on base; see {@link universalStandards}. */
  universal?: number;
  applies_to?: string[];
  task_signatures?: string[];
  path?: string;
  references_dir?: string;
  /** The tree the module was loaded from: the global standards dir or a repo's. */
  root?: string;
  /** Set on a module from a repo's own tree: that repo's directory name. */
  repo?: string;
  [key: string]: unknown;
}

/** Where a repo keeps standards that apply only to workspaces that check it out. */
export const REPO_STANDARDS_DIR = path.join(".werkmeister", "standards");

export function repoStandardsDir(repo: string): string {
  return path.join(repo, REPO_STANDARDS_DIR);
}

/** domain → module, as {@link loadStandardsModules} returns them. */
export type StandardModules = Record<string, StandardModule>;

/** The `workspace.yml` keys standards resolution reads. */
interface StandardsWorkspaceConfig {
  standards_override?: { add?: string[]; remove?: string[] };
  [key: string]: unknown;
}

/** `.werkmeister/standards.json`, the PreToolUse gate's manifest. */
export type StandardsManifest = {
  generated_by: string;
  universal: string[];
  /**
   * icm only: `path` is the module's absolute path, whose text its gate puts in the deny;
   * `except` the workspace-relative folders of the repos that opted out.
   */
  domains: Record<
    string,
    { applies_to: string[]; summary: string; path?: string; except?: string[] }
  >;
  phase_gate?: PhaseGate;
  /** Selects icm's deny in `gate.ts`; absent on jit (SW-1535). */
  strategy?: "icm";
};

/**
 * Universal standards, in load order: the default set a repo gets until its
 * fragment sets `repo.standards`. While active they are ungated by file type
 * and re-injected on any change. A *domain* standard, by contrast, only
 * activates when something selects it and only re-injects when its
 * `applies_to` globs match the diff.
 *
 * Declared by the modules themselves (`universal: <n>` frontmatter), not by a
 * list in here: which standards form an org's always-on base is that org's
 * content, and this loader ships to orgs whose base is not ours. The number is
 * the load order — the base rubric reads before the constraints built on it,
 * and that ordering is deliberate rather than alphabetical luck, so it needs
 * somewhere explicit to live.
 */
export function universalStandards(modules: StandardModules): string[] {
  return Object.keys(modules)
    .filter((k) => typeof modules[k]["universal"] === "number")
    .sort(
      (a, b) =>
        (modules[a]["universal"] as number) - (modules[b]["universal"] as number) ||
        (a < b ? -1 : 1),
    );
}

/** The configured tree's default set, which `werkmeister machine detect` proposes for a new repo. */
export function defaultStandards(): string[] {
  return universalStandards(loadStandardsModules());
}

const _GIT_TIMEOUT = 5; // seconds; this feeds a SessionStart hook — never hang a launch

function isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Repo-relative paths changed on this branch: branch-vs-base ∪ uncommitted.
 *
 * Best-effort and silent — any git failure, non-zero exit, or timeout
 * contributes nothing rather than throwing (this feeds a launch hook). Base
 * ref is the first of origin/main, main that resolves; if neither does, the
 * branch-scope diff is skipped and only uncommitted changes are reported.
 */
function changedPaths(repo: string): string[] {
  function git(...args: string[]): string[] {
    let res;
    try {
      res = run(["git", "-C", repo, ...args], { capture: true, timeout: _GIT_TIMEOUT });
    } catch {
      return [];
    }
    if (res.status !== 0) return [];
    return res.stdout.split("\n").filter((line) => line);
  }

  const paths = new Set<string>();

  const base = ["origin/main", "main"].find(
    (b) => git("rev-parse", "--verify", "--quiet", b).length,
  );
  if (base) {
    const mergeBase = git("merge-base", "HEAD", base);
    if (mergeBase.length) {
      for (const p of git("diff", "--name-only", `${mergeBase[0]}...HEAD`)) paths.add(p);
    }
  }

  // Uncommitted: porcelain lines are "XY <path>" (or "XY <old> -> <new>" on
  // rename); take the path column, unquote, keep the destination on renames.
  for (const line of git("status", "--porcelain")) {
    let p = line.slice(3);
    if (p.includes(" -> ")) {
      const parts = p.split(" -> ");
      p = parts[parts.length - 1];
    }
    p = p.trim().replace(/^"+|"+$/g, "");
    if (p) paths.add(p);
  }

  return [...paths].sort();
}

/**
 * (domain, summary) for every standard whose applies_to matches a file
 * changed on this branch, plus the universal ones whenever any file changed at
 * all. A workspace with a gate manifest gets only the standards active in it:
 * the others have no skill there to re-invoke.
 *
 * Returns [] when nothing changed or no module resolves — the caller reads
 * empty as "inject no block". Never throws: the git layer is best-effort and
 * loadStandardsModules() skips malformed modules.
 */
export function standardsMatchingDiff(
  workspace: string,
  modules?: StandardModules | null,
): Array<[string, string]> {
  if (modules === undefined || modules === null) {
    modules = loadStandardsModules(null, repoDirs(workspace));
  }
  const manifest = loadManifest(workspace);
  const universalKeys = manifest?.["universal"];
  const domains = manifest?.["domains"];
  // A damaged manifest filters nothing, as the gate fails open on one.
  if (Array.isArray(universalKeys) && isDict(domains)) {
    modules = Object.fromEntries(
      Object.entries(modules).filter(([key]) => universalKeys.includes(key) || key in domains),
    );
  }
  if (!Object.keys(modules).length) return [];

  const changed = new Set<string>();
  for (const repo of repoDirs(workspace)) {
    for (const p of changedPaths(repo)) changed.add(p);
  }
  if (!changed.size) return [];

  const universal = universalStandards(modules);
  const matched: Array<[string, string]> = [];
  for (const domain of Object.keys(modules).sort()) {
    if (universal.includes(domain)) continue;
    const meta = modules[domain];
    const globs: string[] = meta["applies_to"] ?? [];
    // ponytail: fnmatch maps '*'/'**' to '.*' but leaves '/' literal, so a
    // `**/*.service.ts` glob needs a slash — repo-root files under-match.
    // Harmless: `changed` paths are repo-relative and source lives in
    // subdirs, so they carry a slash; worst case = one standard not
    // re-injected. Swap to a real glob matcher if root-level matching ever
    // matters.
    let hit = false;
    for (const p of changed) {
      if (globs.some((g) => fnmatch(p, g))) {
        hit = true;
        break;
      }
    }
    if (hit) matched.push([domain, String(meta["summary"] ?? "").trim()]);
  }

  for (const uni of universal) {
    matched.push([uni, String(modules[uni]["summary"] ?? "").trim()]);
  }
  return matched;
}

/**
 * The standard-shaped files: flat `<key>.md` + `<key>/STANDARD.md`.
 *
 * The single source of this file set — both the loader and the structural
 * validator scan it, and the validator only works if it sees *exactly* what
 * the loader would load. Keeping the globs in one place makes that contract
 * self-enforcing (repos/*.md are excluded: not top-level, not STANDARD.md).
 */
function iterStandardFiles(standardsDir: string): string[] {
  const entries = fs.readdirSync(standardsDir, { withFileTypes: true });
  const flat = entries
    // A flat module is named for its domain, and a domain key is lowercase
    // kebab (`w9r-<domain>-standard` is built from it). That excludes the
    // README.md / CONTRIBUTING.md a standards repo has at its root — which
    // otherwise parse as modules with no `domain:` and fail the structural
    // gate. Matching on shape rather than an ignore list means there is no
    // list to keep up to date.
    .filter((e) => /^[a-z0-9-]+\.md$/.test(e.name))
    .map((e) => path.join(standardsDir, e.name))
    .sort();
  const nested = entries
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(standardsDir, e.name, "STANDARD.md")))
    .map((e) => path.join(standardsDir, e.name, "STANDARD.md"))
    .sort();
  return [...flat, ...nested];
}

/**
 * Parse docs/standards/ modules (flat <key>.md or <key>/STANDARD.md) into
 * {domain: metadata}.
 *
 * Only top-level modules carry a `domain:` — the per-repo snippets under
 * repos/ are keyed by repo, not domain, and are not loadable standards.
 * Files without valid frontmatter are skipped (a malformed module should
 * not block workspace init).
 *
 * *repoPaths* are the workspace's repo checkouts: each one's
 * {@link REPO_STANDARDS_DIR} is merged in, tagged with `repo`. A repo module
 * whose domain the global tree already has is dropped — the global one wins,
 * and `werkmeister standards check` reports the clash.
 */
export function loadStandardsModules(
  standardsDir?: string | null,
  repoPaths: string[] = [],
): StandardModules {
  if (standardsDir === undefined || standardsDir === null) {
    standardsDir = standardsDirPath();
  }
  const modules = loadTree(standardsDir);
  for (const repo of repoPaths) {
    for (const [domain, meta] of Object.entries(loadTree(repoStandardsDir(repo)))) {
      if (domain in modules) continue;
      modules[domain] = { ...meta, repo: path.basename(repo) };
    }
  }
  return modules;
}

function loadTree(standardsDir: string): StandardModules {
  const modules: StandardModules = {};
  if (!(fs.existsSync(standardsDir) && fs.statSync(standardsDir).isDirectory())) {
    return modules;
  }
  for (const filePath of iterStandardFiles(standardsDir)) {
    const meta = parseFrontmatter(filePath);
    const domain = meta["domain"];
    // It becomes a folder name (`w9r-<domain>-standard`), so a `/` in it could write outside the workspace (SW-1629).
    if (!domain || !/^[\w.-]+$/.test(String(domain))) continue;
    meta["path"] = filePath;
    meta["root"] = standardsDir;
    if (path.basename(filePath) === "STANDARD.md") {
      const refs = path.join(path.dirname(filePath), "references");
      if (
        fs.existsSync(refs) &&
        fs.statSync(refs).isDirectory() &&
        fs.readdirSync(refs).some((n) => n.endsWith(".md"))
      ) {
        meta["references_dir"] = refs;
      }
    }
    modules[String(domain)] = meta;
  }
  return modules;
}

/** Frontmatter dict of a module file; `{}` on any read/parse failure. */
export function parseFrontmatter(filePath: string): StandardModule {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch {
    return {};
  }
  if (!text.startsWith("---\n")) return {};
  const end = text.indexOf("\n---", 4);
  if (end === -1) return {};
  let data: unknown;
  try {
    data = YAML.parse(text.slice(4, end));
  } catch {
    return {};
  }
  return isDict(data) ? data : {};
}

/**
 * What JIT workspace init prints: one string per standards key that a service or
 * the archetype it uses names and no module has.
 *
 * An unknown key means services.yaml and docs/standards/ have drifted —
 * surface it clearly at workspace time rather than silently dropping the
 * row. Also reports archetype drift (unknown `archetype:` reference,
 * both-forms conflict) via lib/archetypes. An archetype no service uses is
 * left out: see {@link serviceStandardsProblems} for its warning.
 */
export function validateServiceStandards(
  servicesConfig: ServicesConfig,
  modules: StandardModules,
  archetypes?: ArchetypeRegistry | null,
): string[] {
  const used = usedArchetypes(servicesConfig);
  const inUse = Object.fromEntries(
    Object.entries(archetypes ?? loadArchetypes()).filter(([name]) => used.has(name)),
  );
  const { errors, warnings } = serviceStandardsProblems(servicesConfig, modules, inUse);
  return [...errors, ...warnings];
}

function usedArchetypes(servicesConfig: ServicesConfig): Set<string> {
  return new Set(
    Object.values(servicesConfig).flatMap((d) =>
      isDict(d) && d["archetype"] ? [String(d["archetype"])] : [],
    ),
  );
}

/**
 * Every standards key that resolves to no module, split by whether it fails
 * `werkmeister standards check`. A name from {@link REGISTRY_DEFAULTS} only
 * warns, and so does an archetype no service uses: a new default must not fail
 * every checkout whose standards tree lacks its module yet (SW-1446, SW-1631).
 */
export function serviceStandardsProblems(
  servicesConfig: ServicesConfig,
  modules: StandardModules,
  archetypes?: ArchetypeRegistry | null,
): { errors: string[]; warnings: string[] } {
  if (archetypes === undefined || archetypes === null) archetypes = loadArchetypes();
  const errors = validateServiceArchetypes(servicesConfig, archetypes);
  const warnings: string[] = [];
  const used = usedArchetypes(servicesConfig);

  for (const name of Object.keys(archetypes).sort()) {
    const arch = archetypes[name];
    if (!isDict(arch)) continue;
    const defaults: string[] = REGISTRY_DEFAULTS.archetypes[name]?.standards ?? [];
    for (const key of arch["standards"] ?? []) {
      // No universal-key exemption: a universal is a module like any other, so
      // `key in modules` already covers it.
      if (!(key in modules)) {
        const msg =
          `services.yaml: archetype '${name}' lists unknown standard ` +
          `'${key}' — no docs/standards/${key}.md with \`domain: ${key}\``;
        if (!used.has(name)) warnings.push(`${msg} (no service uses it, so this is a warning)`);
        else if (defaults.includes(key))
          warnings.push(
            `${msg} (a werkmeister default, so this is a warning: update your standards ` +
              `checkout, or ignore it if your tree leaves this one out)`,
          );
        else errors.push(msg);
      }
    }
  }

  for (const [svc, svcDef] of Object.entries(servicesConfig)) {
    if (!isDict(svcDef) || svcDef["archetype"]) continue;
    for (const key of svcDef["standards"] ?? []) {
      if (!(key in modules)) {
        errors.push(
          `services.yaml: service '${svc}' lists unknown standard '${key}' ` +
            `— no docs/standards/${key}.md with \`domain: ${key}\``,
        );
      }
    }
  }
  return { errors, warnings };
}

/**
 * One error per name in a repo's `standards` or `standards_remove` that no
 * module has: a typo there would silently leave a standard off or on.
 * *ownModules* holds each repo's own tree, whose names only that repo can use.
 */
export function repoStandardsProblems(
  reposConfig: ReposConfig,
  modules: StandardModules,
  ownModules: Record<string, StandardModules> = {},
): string[] {
  const errors: string[] = [];
  for (const [repo, entry] of Object.entries(reposConfig)) {
    for (const field of ["standards", "standards_remove"] as const) {
      for (const key of entry?.[field] ?? []) {
        if (key in modules || key in (ownModules[repo] ?? {})) continue;
        errors.push(
          `services.yaml: repo '${repo}' lists unknown standard '${key}' under \`${field}:\` ` +
            `— no docs/standards/${key}.md with \`domain: ${key}\``,
        );
      }
    }
  }
  return errors;
}

/**
 * Structural integrity of the standards source tree (regression gate).
 *
 * Scans the standard-shaped files DIRECTLY — the same globs
 * loadStandardsModules uses — and parses each itself, rather than trusting
 * loadStandardsModules' output: that loader deliberately *drops* files with
 * malformed frontmatter or no domain (forgiving, so one bad edit can't break
 * workspace init), which is exactly why such breakage is silent. This
 * validator looks upstream of that safety net. Returns error strings; never
 * throws. repos/*.md are excluded (they are not *.md at top level nor
 * *\/STANDARD.md).
 */
export function validateStandardModules(standardsDir?: string | null): string[] {
  if (standardsDir === undefined || standardsDir === null) {
    standardsDir = standardsDirPath();
  }
  const errors: string[] = [];
  if (!(fs.existsSync(standardsDir) && fs.statSync(standardsDir).isDirectory())) {
    return errors;
  }

  for (const filePath of iterStandardFiles(standardsDir)) {
    const rel = path.relative(standardsDir, filePath);
    const meta = parseFrontmatter(filePath);

    const domain = meta["domain"];
    if (!(typeof domain === "string" && domain.trim())) {
      errors.push(`${rel}: unparseable frontmatter or missing \`domain:\``);
      continue; // every remaining check needs a parsed dict
    }

    const summary = meta["summary"];
    if (!(typeof summary === "string" && summary.trim())) {
      errors.push(`${rel}: missing or empty \`summary:\``);
    }

    const appliesTo = meta["applies_to"];
    if (
      !(
        Array.isArray(appliesTo) &&
        appliesTo.length &&
        appliesTo.every((g) => typeof g === "string" && g.trim())
      )
    ) {
      errors.push(
        `${rel}: \`applies_to:\` must be a non-empty list of non-empty globs ` +
          `(empty means the standard never loads and never re-injects)`,
      );
    }

    const phase = meta["phase"];
    if (
      phase !== undefined &&
      phase !== null &&
      !(
        Array.isArray(phase) &&
        phase.length &&
        phase.every((p) => typeof p === "string" && p.trim())
      )
    ) {
      errors.push(
        `${rel}: \`phase:\` if present must be a non-empty list of strings ` +
          `(a scalar string silently breaks skill_gen's substring gate)`,
      );
    }

    const universal = meta["universal"];
    if (universal !== undefined && universal !== null && !Number.isInteger(universal)) {
      errors.push(
        `${rel}: \`universal:\` if present must be an integer (its load order) ` +
          `— \`universal: true\` reads as universal but silently is not`,
      );
    }

    const expected =
      path.basename(filePath) === "STANDARD.md"
        ? path.basename(path.dirname(filePath))
        : path.basename(filePath, ".md");
    if (domain.trim() !== expected) {
      errors.push(
        `${rel}: \`domain: ${domain}\` does not match its location ` +
          `(expected \`${expected}\` — w9r-<domain>-standard would diverge ` +
          `from where the standard lives)`,
      );
    }
  }

  return errors;
}

/**
 * The result of {@link checkStandards}: facts about the standards trees, not a
 * rendered report.
 *
 * @example
 * ```ts
 * import { checkStandards, type StandardsCheck } from "werkmeister-core/sdk";
 *
 * const check: StandardsCheck = checkStandards();
 * if (check.moduleCount === 0) console.error(`unusable standards tree: ${check.errors[0]}`);
 * else console.log(`${check.moduleCount} modules in ${check.dir}, ${check.errors.length} problems`);
 * ```
 */
export interface StandardsCheck {
  /** The global standards folder that was checked, resolved even when it does not exist. */
  dir: string;
  /** The per-repo standards folders (`.werkmeister/standards` in each repo under your repos root) that were checked too. */
  repoTrees: string[];
  /** Standard modules found, repo folders included. Zero means the global folder is missing or empty. */
  moduleCount: number;
  /** One message per problem found; empty means every module is well-formed. */
  errors: string[];
  /**
   * Problems that do not fail the check: a missing module named by an archetype no service uses, or by werkmeister's
   * own defaults for a built-in archetype; and uncommitted changes or commits not on origin in the global folder's git
   * checkout. Empty when there are none.
   */
  warnings: string[];
}

// Errors come back as data because a hook that must never block a launch and a
// CI gate that must fail loudly both call this and disagree about what a
// problem is worth. A missing or empty tree is an error, not a clean
// zero-module pass, and those are the only cases that leave moduleCount at zero,
// so a renderer can tell "tree unusable" from "modules malformed".
/**
 * Checks the standards: the global folder (the `overrides.standards_dir`
 * setting in your werkmeister config, if set) and each repo's
 * `.werkmeister/standards` folder. It validates each module's frontmatter, the
 * links and references between modules, name clashes between repo and global modules, and
 * the standards each registered service and repo names. It also runs `git` in the global
 * folder, to warn about changes there that are not on origin (as last fetched). It changes
 * nothing and does not call the werkmeister daemon.
 *
 * It also checks the eval cases a standard ships in `<domain>/eval/<case>/`: each must parse, and its check must pass
 * the case's good samples and fail its bad ones. This calls no model and runs no code from the folder.
 *
 * A `.werkmeister/projects.yaml` in the global folder is an error when werkmeister would refuse to load it: one that
 * holds an email, a `default` or a key that looks like a secret, or that is not a valid map of projects.
 *
 * @param tree - Another standards folder to check in place of the global one, such as a branch of it
 *   before you merge. The repos' folders are then not checked, only read for the standards services and repos name.
 * @returns The folders checked, how many modules were found, and every problem
 *   as a message. It never decides pass or fail for you: treat a non-empty
 *   `errors` as a failure if your use needs that.
 *
 * @example
 * ```ts
 * import { checkStandards } from "werkmeister-core/sdk";
 *
 * const { errors, moduleCount } = checkStandards();
 * for (const e of errors) console.error(e);
 * process.exitCode = errors.length ? 1 : 0;
 * console.log(`${moduleCount} module(s) checked`);
 * ```
 */
export function checkStandards(tree?: string): StandardsCheck {
  const dir = tree === undefined ? standardsDirPath() : path.resolve(tree);
  const allRepoTrees = repoStandardTrees();
  const repoTrees = tree === undefined ? allRepoTrees : [];

  const missing = !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory();
  const problem =
    tree === undefined ? standardsDirProblem() : missing ? `${dir} is not a standards tree` : null;
  if (problem) return { dir, repoTrees, moduleCount: 0, errors: [problem], warnings: [] };

  const modules = loadStandardsModules(dir);
  if (!Object.keys(modules).length) {
    return {
      dir,
      repoTrees,
      moduleCount: 0,
      errors: [`no standard modules found in ${dir}`],
      warnings: [],
    };
  }

  const all: StandardModules = { ...modules };
  const ownModules: Record<string, StandardModules> = {};
  const repoErrors: string[] = [];
  const linkErrors = brokenLinks(dir, modules);
  // This tree's cases first, so a repo's can't use up the budget before them.
  const budget = caseBudget();
  const caseErrors = loadEvalCases(modules, budget).errors;
  // Read with `tree` too: a service or a repo may name the repo's own standard.
  for (const repoTree of allRepoTrees) {
    const repo = path.basename(path.resolve(repoTree, "..", ".."));
    const repoModules = loadTree(repoTree);
    ownModules[repo] = repoModules;
    const tag = (e: string) => `${repo}: ${e}`;
    repoErrors.push(...validateStandardModules(repoTree).map(tag));
    repoErrors.push(...validateModuleReferences(repoModules).map(tag));
    if (tree === undefined) {
      repoErrors.push(...loadEvalCases(repoModules, budget).errors.map(tag));
      linkErrors.push(...brokenLinks(repoTree, repoModules).map(tag));
    }
    for (const domain of Object.keys(repoModules)) {
      if (domain in modules) {
        repoErrors.push(
          tag(`\`${domain}\` is also a module in ${dir}, which wins; rename this one`),
        );
      } else {
        all[domain] = repoModules[domain];
      }
    }
  }

  const service = serviceStandardsProblems(loadServices(), all);
  return {
    dir,
    repoTrees,
    moduleCount: Object.keys(tree === undefined ? all : modules).length,
    errors: [
      ...[sharedProjects(undefined, dir).problem ?? []].flat(),
      ...validateStandardModules(dir),
      ...validateModuleReferences(modules),
      ...linkErrors,
      ...caseErrors,
      ...(tree === undefined ? repoErrors : []),
      ...service.errors,
      ...repoStandardsProblems(loadReposConfig(), modules, ownModules),
    ],
    warnings: [...service.warnings, ...(tree === undefined ? checkoutWarnings(dir) : [])],
  };
}

/**
 * SW-1515: changes to the standards go by PR, so a checkout with its own changes is one nobody reviewed.
 * Silent when git can't answer or *dir* is not a tracked folder: a warning never rests on a guess.
 */
function checkoutWarnings(dir: string): string[] {
  const git = (...args: string[]): string | null => {
    try {
      // --no-optional-locks: a check must not hold the index lock of a checkout a person works in.
      return capture(["git", "--no-optional-locks", "-C", dir, ...args], { timeout: _GIT_TIMEOUT });
    } catch {
      return null;
    }
  };
  if (!git("ls-files", "--error-unmatch", ".")) return [];
  const byPr = "Changes to the standards go by PR";
  const out: string[] = [];
  const dirty = git("status", "--porcelain", "--", ".");
  if (dirty)
    out.push(`${dir} has uncommitted changes: ${dirty.split("\n").length} file(s). ${byPr}`);
  // With no origin ref, every commit would count as local.
  if (git("for-each-ref", "--count=1", "refs/remotes/origin")) {
    const ahead = Number(
      git("rev-list", "--count", "HEAD", "--not", "--remotes=origin", "--", "."),
    );
    if (ahead > 0) out.push(`${dir} has ${ahead} local commit(s) that are not on origin. ${byPr}`);
  }
  return out;
}

/**
 * The {@link REPO_STANDARDS_DIR} of every main checkout under `paths.repos_root`, sorted.
 * Linked worktrees are skipped: they repeat their main checkout's tree.
 */
export function repoStandardTrees(reposRoot: string = getReposRoot()): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(reposRoot).sort();
  } catch {
    return [];
  }
  return names
    .map((name) => path.join(reposRoot, name))
    .filter((repo) =>
      fs.statSync(path.join(repo, ".git"), { throwIfNoEntry: false })?.isDirectory(),
    )
    .map(repoStandardsDir)
    .filter((tree) => fs.statSync(tree, { throwIfNoEntry: false })?.isDirectory());
}

/**
 * Domains whose `task_signatures` appear in the workspace task text.
 *
 * Task-time routing, distinct from the edit-time gate: the starting_prompt /
 * task names the libraries and concepts up front (e.g. 'RemoteGraphQLDataSource',
 * 'federation'), so a domain the service selection didn't imply is surfaced
 * *before any code is authored* — the window the gate structurally misses,
 * since a Write payload already contains the drafted file. Case-insensitive
 * substring: a coarse net at the gate's altitude, not an import parser.
 */
export function domainsMatchingTaskText(taskText: string, modules: StandardModules): Set<string> {
  if (!taskText) return new Set();
  const haystack = taskText.toLowerCase();
  const matched = new Set<string>();
  for (const [key, meta] of Object.entries(modules)) {
    const sigs: unknown[] = meta["task_signatures"] ?? [];
    if (sigs.some((sig) => haystack.includes(String(sig).toLowerCase()))) {
      matched.add(key);
    }
  }
  return matched;
}

/** What {@link resolveStandards} works out for a workspace. */
export interface ResolvedStandards {
  /** Active standards: the default set first, in its declared order, then the rest by name. */
  active: string[];
  /** Modules that exist but are not active, by name. */
  notActive: string[];
  /** Active standard → the workspace's repos that opted out of it. Only standards with such a repo have a key. */
  exceptRepos: Record<string, string[]>;
}

/**
 * Compute a workspace's standards (docs/jit-context-system.md §4.1).
 *
 * Each repo is resolved on its own, so one repo's opt-out never changes
 * another repo's rules, and the results are joined. workspace.yml
 * `standards_override` applies last. The workspace's *selected* services
 * (its declared intent) win over the repo-derived set: a monorepo spans
 * ui/graphql/api, so a repo-level union would activate everything for every
 * workspace on it. Repo-derived services are the fallback when the workspace
 * has no service selection. Only keys with a real module survive (unknown keys
 * are reported by checkStandards, not here).
 */
export function resolveStandards(
  repoNames: string[],
  servicesConfig: ServicesConfig,
  reposConfig: ReposConfig,
  workspaceConfig?: StandardsWorkspaceConfig | null,
  modules?: StandardModules | null,
  localServices?: string[] | null,
  archetypes?: ArchetypeRegistry | null,
): ResolvedStandards {
  if (modules === undefined || modules === null) modules = loadStandardsModules();
  if (archetypes === undefined || archetypes === null) archetypes = loadArchetypes();

  const universal = universalStandards(modules);
  const ownerOf = (key: string) => modules[key]?.repo;
  const defaults = universal.filter((key) => !ownerOf(key));
  const wc = workspaceConfig ?? {};
  const override = wc["standards_override"] ?? {};
  // Task-time routing: surface domains the task text names but service selection missed.
  const taskText = ["starting_prompt", "task", "description"]
    .map((k) => (wc[k] ? String(wc[k]) : ""))
    .join(" ");
  const taskMatches = [...domainsMatchingTaskText(taskText, modules)].filter((k) => !ownerOf(k));
  const selected = localServices ?? [];
  const fromServices = (services: string[]) =>
    services.flatMap((svc) => serviceStandards(servicesConfig[svc], archetypes));

  const byRepo = new Map<string, Set<string>>();
  for (const repo of repoNames) {
    const entry = reposConfig[repo] ?? {};
    const services = selected.length
      ? selected.filter((svc) => servicesConfig[svc]?.repo === repo)
      : (entry.services ?? []);
    const wanted = new Set([
      ...(entry.standards ?? [...defaults, ...taskMatches]),
      ...fromServices(services),
      ...Object.keys(modules).filter((key) => ownerOf(key) === repo),
    ]);
    for (const key of entry.standards_remove ?? []) wanted.delete(key);
    byRepo.set(repo, wanted);
  }

  const outside = (repo: string | undefined) => !repo || !byRepo.has(repo);
  const active = new Set([
    ...[...byRepo.values()].flatMap((wanted) => [...wanted]),
    ...(byRepo.size ? [] : [...defaults, ...taskMatches]),
    ...fromServices(selected.filter((svc) => outside(servicesConfig[svc]?.repo))),
    ...Object.keys(modules).filter((key) => ownerOf(key) && outside(ownerOf(key))),
    ...(override["add"] ?? []),
  ]);
  for (const key of override["remove"] ?? []) active.delete(key);
  for (const key of [...active]) {
    if (!(key in modules)) active.delete(key); // only keys that resolve to a real module
  }

  // Universals in their declared order (base first) — standardsMatchingDiff
  // honors the same order; alphabetical here only matched by coincidence.
  const sortKey = (k: string): [number, number, string] =>
    universal.includes(k) ? [0, universal.indexOf(k), ""] : [1, 0, k];
  const ordered = [...active].sort((a, b) => {
    const ka = sortKey(a);
    const kb = sortKey(b);
    if (ka[0] !== kb[0]) return ka[0] - kb[0];
    if (ka[1] !== kb[1]) return ka[1] - kb[1];
    return ka[2] < kb[2] ? -1 : ka[2] > kb[2] ? 1 : 0;
  });
  const notActive = Object.keys(modules)
    .filter((k) => !active.has(k))
    .sort();

  const exceptRepos: Record<string, string[]> = {};
  for (const key of ordered) {
    if (override["add"]?.includes(key)) continue;
    // Only a default the repo replaced or a name it removed: "didn't ask for it" is not an opt-out.
    const out = [...byRepo.keys()].filter(
      (repo) =>
        !byRepo.get(repo)?.has(key) &&
        (reposConfig[repo]?.standards_remove?.includes(key) ||
          (reposConfig[repo]?.standards && defaults.includes(key))),
    );
    if (out.length) exceptRepos[key] = out;
  }
  return { active: ordered, notActive, exceptRepos };
}

/** {@link resolveStandards} as (active, notActive), for callers that don't show which repo opted out. */
export function resolveActiveStandards(
  ...args: Parameters<typeof resolveStandards>
): [string[], string[]] {
  const { active, notActive } = resolveStandards(...args);
  return [active, notActive];
}

/** The "applies to" suffix for a standard some of the workspace's repos opted out of. */
export function exceptSuffix(repos: string[] | undefined): string {
  return repos?.length ? `, except in ${repos.map((r) => `\`${r}\``).join(", ")}` : "";
}

/**
 * The PreToolUse gate's manifest (`.werkmeister/standards.json`, gate design
 * §2.2): domain -> {applies_to, summary} for every active non-universal
 * standard, plus the active universal keys, plus `phase_gate` (the work
 * type's pre-implementation gate, `gate.ts`) when the plan has one. Built
 * from `resolveActiveStandards` output so it can never diverge from the
 * AGENTS.md routing table — one compilation of the same resolution, not a
 * second source of truth.
 */
export function buildStandardsManifest(
  active: string[],
  modules: StandardModules,
  phaseGate: PhaseGate | null = null,
): StandardsManifest {
  const universal = universalStandards(modules);
  const domains: StandardsManifest["domains"] = {};
  for (const key of active) {
    if (universal.includes(key)) continue;
    domains[key] = {
      applies_to: Array.from(modules[key]?.["applies_to"] ?? []),
      summary: String(modules[key]?.["summary"] ?? "").trim(),
    };
  }
  const manifest: StandardsManifest = {
    generated_by: "werkmeister workspace init",
    universal: active.filter((key) => universal.includes(key)),
    domains,
  };
  // Omitted rather than null so a workspace with no gate keeps a byte-identical
  // manifest and `werkmeister skills check` does not flag it stale.
  if (phaseGate) {
    manifest["phase_gate"] = { ...phaseGate };
  }
  return manifest;
}

/**
 * icm's gate manifest (SW-1535). Its `domains` hold the universal standards too: they never
 * trigger a deny, but go along with the first one (gate.ts). *except*: see {@link StandardsManifest}.
 */
export function buildIcmStandardsManifest(
  active: string[],
  modules: StandardModules,
  except: Record<string, string[]> = {},
): StandardsManifest {
  const domains: StandardsManifest["domains"] = {};
  for (const key of active) {
    domains[key] = {
      applies_to: [...(modules[key]["applies_to"] ?? [])],
      summary: String(modules[key]["summary"] ?? "").trim(),
      path: path.resolve(String(modules[key]["path"])),
      ...(except[key] ? { except: except[key] } : {}),
    };
  }
  return { ...buildStandardsManifest(active, modules), domains, strategy: "icm" };
}

/**
 * Write the gate manifest to `.werkmeister/standards.json` (projected artifact,
 * same do-not-hand-edit contract as the other generated files).
 */
export function writeStandardsManifest(workspaceRoot: string, manifest: StandardsManifest): string {
  const filePath = path.join(dotDir(workspaceRoot), "standards.json");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(manifest, null, 2) + "\n");
  return filePath;
}

/** Files matching `*.md` directly inside *dir*, sorted. */
export function globMd(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter((n) => n.endsWith(".md"))
    .map((n) => path.join(dir, n))
    .sort();
}

/** Doc content after the frontmatter block. */
export function moduleBody(filePath: string): string {
  const text = fs.readFileSync(filePath, "utf8");
  if (text.startsWith("---\n")) {
    const end = text.indexOf("\n---", 4);
    if (end !== -1) {
      return text.slice(end + 4).replace(/^\n+/, "");
    }
  }
  return text;
}

/** False for an `#anchor`, `mailto:` or any other scheme, and `//host/path`. */
export function isRelativeLink(target: string): boolean {
  return !/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target);
}

// `html` so that a link in an HTML comment is not read as Markdown.
const markdown = new MarkdownIt({ html: true });
// The default encodes the target, and an error must name it as the author wrote it.
markdown.normalizeLink = (target) => target;

/** The target of each link and image in *body*. */
function linkTargets(body: string): string[] {
  // The parser has no footnotes: it would read `[^1]: Deprecated` as a link to `Deprecated`.
  // It starts a line, after any quote and list markers.
  const text = body.replace(
    /^((?:[ \t>]|[-*+][ \t]|\d+[.)][ \t])*)\[\^(?=[^\]\n]+\]:)/gm,
    "$1\\[^",
  );
  return markdown
    .parse(text, {})
    .flatMap((block) => block.children ?? [])
    .flatMap((token) => token.attrGet("href") ?? token.attrGet("src") ?? []);
}

function decoded(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target; // a bare `%`, as in `100%.md`
  }
}

/**
 * SW-1667: each relative link in the tree's standards and their references that points at nothing
 * or leaves the repo. ICM workspaces read these files as they are, so nothing repairs a link there.
 */
function brokenLinks(standardsDir: string, modules: StandardModules): string[] {
  let root = standardsDir;
  try {
    root = fs.realpathSync(standardsDir); // git counts --show-cdup from the real folder
    const up = ["git", "-C", root, "rev-parse", "--show-cdup"];
    root = path.resolve(root, capture(up, { timeout: _GIT_TIMEOUT }));
  } catch {
    // Not a checkout: the tree is all there is to link to.
  }
  const files = Object.values(modules).flatMap((m) => [
    m.path ?? [],
    m.references_dir ? globMd(m.references_dir) : [],
  ]);
  const found = files.flat().flatMap((file) => {
    const folder = fs.realpathSync(path.dirname(file));
    return linkTargets(moduleBody(file)).flatMap((target) => {
      if (!isRelativeLink(target)) return [];
      const to = decoded(target.replace(/[?#].*/, ""));
      const dest = to.startsWith("/") ? path.join(root, to) : path.resolve(folder, to);
      const where = `${path.relative(standardsDir, file)}: link to \`${target}\``;
      const parts = path.relative(root, dest).split(path.sep);
      // Not looked up on disk: an autonomous run may check a tree, but learn nothing outside its workspace.
      if (parts[0] === "..") return [`${where} leaves the repo; use a full URL`];
      let at = root;
      try {
        for (const part of parts) {
          at = path.join(at, part);
          // shortcut: a link through a symlink isn't checked, since the symlink may lead out of the repo.
          if (fs.lstatSync(at).isSymbolicLink()) return [];
        }
        return [];
      } catch {
        return [`${where} points at nothing`];
      }
    });
  });
  return [...new Set(found)];
}

/**
 * Authoring invariants (§3): every reference is linked
 * from its STANDARD.md index; every ap- file additionally has an inline
 * don't-line bullet linking to it.
 */
export function validateModuleReferences(
  modules?: Record<string, Record<string, any>> | null,
  standardsDir?: string | null,
): string[] {
  if (modules === undefined || modules === null) {
    modules = loadStandardsModules(standardsDir);
  }
  const errors: string[] = [];
  for (const domain of Object.keys(modules).sort()) {
    const meta = modules[domain];
    const body = moduleBody(meta["path"]);
    if (body.includes("TODO(graduate)")) {
      errors.push(
        `${domain}: STANDARD.md has an unfilled ` +
          `TODO(graduate) marker — run w9r-author before committing`,
      );
    }
    const refsDir = meta["references_dir"];
    if (!refsDir) continue;
    for (const ref of globMd(refsDir)) {
      const refName = path.basename(ref);
      const refBody = moduleBody(ref);
      if (refBody.includes("TODO(graduate)")) {
        errors.push(
          `${domain}: references/${refName} has an ` +
            `unfilled TODO(graduate) marker — run w9r-author before committing`,
        );
      }
      const canonical = String(parseFrontmatter(ref)["canonical"] ?? "");
      if (canonical === "TODO") {
        errors.push(
          `${domain}: references/${refName} has a ` +
            `placeholder canonical: TODO — fill in the real repo:path`,
        );
      }
      const link = `(references/${refName})`;
      if (!body.includes(link)) {
        errors.push(`${domain}: references/${refName} is not linked from STANDARD.md`);
      } else if (
        refName.startsWith("ap-") &&
        !new RegExp(`^\\s*[-*] .*\\(references/${escapeRegex(refName)}\\)`, "m").test(body)
      ) {
        errors.push(
          `${domain}: references/${refName} needs ` + `an inline don't-line bullet linking to it`,
        );
      }
    }
  }
  return errors;
}
