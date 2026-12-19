/**
 * The workspace prompt-spec chain: input resolution, the wizard's prompt
 * definitions, and their serialisation to the prompt-spec JSON the form is built from.
 *
 * This lives in core because both drivers need it in-process. The CLI renders
 * these prompts in a terminal wizard (`runWizard` — rendering stays CLI-side)
 * and the dashboard/extension turn the same spec into an RJSF form via
 * {@link buildFormSchema}. Core used to reach the second path by spawning
 * `werkmeister workspace new --print-form-schema`, which made core depend on the CLI
 * that depends on core — see note 087, `core never drives the CLI`.
 *
 * Moved verbatim from `apps/cli/src/commands/init_workspace.ts` and
 * `workspace.ts`; the CLI imports every name it still uses back from here.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { COMPOSE_FILE } from "./compose_file.js";
import {
  dotDir,
  envVar,
  loadReposConfig,
  loadServices,
  type ReposConfig,
  type ServicesConfig,
} from "./config.js";
import { readEnvFile } from "./env_file.js";
import type { PromptEntry, PromptSpecJson } from "./form_schema.js";
import type { PromptSpec } from "./global_config.js";
import { HARNESS_IDS } from "./harness/types.js";
import {
  defaultProject,
  issueIdOf,
  issueTrackerOrNull,
  projectForRepos,
  TRACKER_IDS,
  trackerById,
} from "./issue_tracker.js";
import { resolveModel } from "./model_tiers.js";
import { ProcError, run as procRun } from "./proc.js";
import { loadProjects } from "./projects.js";
import { workspaceServices } from "./registry_sync.js";
import { info, warn } from "./reporter.js";
import { listWorkflowTypes } from "./strategies/icm_external.js";
import { STRATEGY_IDS } from "./strategies/types.js";
import {
  _WORKSPACE_CONFIG_NAMES,
  expandUserPath,
  isTrue,
  loadWorkspaceConfig,
} from "./workspace_fields.js";
import { resolveRepos } from "./worktrees.js";

export {
  _WORKSPACE_CONFIG_NAMES,
  expandUserPath,
  isTrue,
  loadWorkspaceConfig,
  readAutonomous,
  readAutoStop,
  readGrants,
  readModel,
  readWorkspaceField,
} from "./workspace_fields.js";

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Workspace config parsing
//
// Preferred format is YAML (`workspace.yml`) — native comment support, more
// readable than JSON. JSONC and legacy JSON are still read for back-compat.
// ---------------------------------------------------------------------------

// Keys are [cliAttr, envName, configField], consulted in order CLI > env > config.
// envName is read as WERKMEISTER_<envName> (envVar).
// `feature` has no env source: every workspace container exports WERKMEISTER_FEATURE
// as its own identity, which would prefill any workspace created from inside one (#148).
export const _INPUT_FIELDS: ReadonlyArray<[string, string | null, string]> = [
  ["feature", null, "feature"],
  ["work_type", "WORK_TYPE", "work_type"],
  ["context_strategy", "CONTEXT_STRATEGY", "context_strategy"],
  ["harness", "HARNESS", "harness"],
  ["repos", "REPOS", "repos"],
  ["services", "SERVICES", "services"],
  ["issue_id", "ISSUE_ID", "issue_id"],
  ["project", "PROJECT", "project"],
  ["test_path", "TEST_PATH", "test_path"],
  ["description", "DESCRIPTION", "description"],
  ["task", "TASK", "task"],
  ["starting_prompt", "STARTING_PROMPT", "starting_prompt"],
  ["labels", "LABELS", "labels"],
  ["group", "GROUP", "group"],
  ["autonomous", "AUTONOMOUS", "autonomous"],
  ["model", "MODEL", "model"],
  ["auto_stop", "AUTO_STOP", "auto_stop"],
];

/**
 * Set *inputs*' `model` to the model its tier (or the default tier) resolves to (SW-577),
 * so create and init record one and no session falls to the harness's own default.
 * Not in {@link resolveInputs}: the create form only asks for fields still unset there.
 */
export function resolveModelInput(inputs: Record<string, string>): void {
  const { model } = resolveModel(inputs.model, inputs.harness || HARNESS_IDS[0]);
  if (model) inputs.model = model;
  else delete inputs.model;
}

/**
 * Resolve and parse the workspace config file. Returns an empty object when the
 * resolved path does not exist or is malformed (parse errors warn rather than
 * crash — a typo should never block init-workspace).
 */
export function loadConfigFile(
  workspaceRoot: string,
  override: string | null,
): Record<string, unknown> {
  const candidates: string[] = [];
  if (override) {
    candidates.push(expandUserPath(override));
  }
  const envOverride = envVar("WORKSPACE_CONFIG");
  if (envOverride) {
    candidates.push(expandUserPath(envOverride));
  }
  const dir = dotDir(workspaceRoot);
  for (const name of _WORKSPACE_CONFIG_NAMES) {
    candidates.push(path.join(dir, name));
  }

  for (const p of candidates) {
    if (!fs.existsSync(p)) {
      continue;
    }
    let data: unknown;
    try {
      data = loadWorkspaceConfig(p);
    } catch (exc) {
      warn(`Config file ${p} unreadable: ${(exc as Error).message} — skipping.`);
      return {};
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      warn(`Config file ${p} must be a mapping — skipping.`);
      return {};
    }
    info(`Loaded workspace config from ${p}`);
    return data as Record<string, unknown>;
  }

  return {};
}

/**
 * Read the metadata keys already present in `<workspace>/.env` so a bare re-run
 * preserves prior workspace config. Only `_INPUT_FIELDS` keys are returned
 * (UPPER_SNAKE → lowercase config-field form).
 */
function loadExistingEnvMetadata(workspaceRoot: string): Record<string, string> {
  const wanted: Record<string, string> = {};
  for (const [, , field] of _INPUT_FIELDS) {
    wanted[field.toUpperCase()] = field;
  }
  // Pre-rename .env keys; a later ISSUE_ID line still wins.
  wanted["JIRA_ID"] = wanted["GITHUB_ISSUE"] = "issue_id";
  const found: Record<string, string> = {};
  for (const [key, value] of Object.entries(readEnvFile(path.join(workspaceRoot, ".env")))) {
    if (key in wanted) found[wanted[key]] = value;
  }
  return found;
}

/**
 * Resolve every input field per the documented precedence
 * (CLI flag > WERKMEISTER_* env var > config file > existing .env > unset).
 */
export function resolveInputs(
  args: Record<string, unknown>,
  workspaceRoot: string,
): Record<string, string> {
  const configData = loadConfigFile(workspaceRoot, (args["config_file"] as string | null) ?? null);
  const existingEnv = loadExistingEnvMetadata(workspaceRoot);
  const resolved: Record<string, string> = {};

  for (const [cliAttr, envName, configField] of _INPUT_FIELDS) {
    const cliValue = args[cliAttr] ?? null;
    const envValue = envName ? (envVar(envName) ?? null) : null;
    // Workspaces made before the rename hold `jira_id` / `github_issue`: read, never written.
    const cfgValue =
      configField === "issue_id"
        ? issueIdOf(configData) || null
        : configField in configData
          ? configData[configField]
          : null;
    const envFileValue = configField in existingEnv ? existingEnv[configField] : null;
    for (const source of [cliValue, envValue, cfgValue, envFileValue]) {
      if (source === null || source === undefined) {
        continue;
      }
      // A multi-value field may arrive from YAML as a list; downstream expects a
      // comma-separated string, so join rather than stringifying the list.
      let text: string;
      if (Array.isArray(source)) {
        text = source
          .map((item) => String(item).trim())
          .filter((item) => item)
          .join(",");
      } else {
        text = String(source).trim();
      }
      if (text) {
        resolved[configField] = text;
        break;
      }
    }
  }
  // SW-413: a blank `services` passed on purpose stays as "" (not dropped), so prepareCreate can tell it from "not given".
  const passed = args["services"];
  if (!resolved.services && passed !== null && passed !== undefined && !String(passed).trim())
    resolved.services = "";
  // Spelling only: no project leaves the refs as typed; create then fails naming the fix.
  const tracker = () =>
    issueTrackerOrNull({ project: resolved.project, text: resolved.issue_id ?? "" });
  if (resolved.issue_id)
    resolved.issue_id = tracker()?.parseRef(resolved.issue_id) ?? resolved.issue_id;
  // SW-468: members as the tracker spells them, minus the lead, so no contract lists it as its own member.
  if (resolved.group) {
    const t = tracker();
    const members = [...new Set(resolved.group.split(",").map((k) => t?.parseRef(k) ?? k))].filter(
      (k) => k !== resolved.issue_id,
    );
    // Empty, not deleted: init then writes `group: []` over a lead-only list instead of keeping it.
    resolved.group = members.join(",");
  }
  if (resolved.autonomous) resolved.autonomous = String(isTrue(resolved.autonomous));
  if (resolved.auto_stop) resolved.auto_stop = String(isTrue(resolved.auto_stop));

  return resolved;
}

/** Derive a kebab-case feature default from the workspace dir name. */
function defaultFeatureFromDir(workspaceName: string): string {
  let parts = workspaceName.split("-");
  if (
    parts.length &&
    parts[0].length === 4 &&
    [...parts[0].toLowerCase()].every((c) => "0123456789abcdef".includes(c))
  ) {
    parts = parts.slice(1);
  }
  return parts.length ? parts.join("-") : workspaceName;
}

/** Best-effort: scan each immediate-child repo's branch for an issue ref the tracker recognises. */
function scrapeIssueId(workspaceRoot: string): string {
  for (const name of fs.readdirSync(workspaceRoot).sort()) {
    const entry = path.join(workspaceRoot, name);
    if (!isDir(entry) || name.startsWith(".")) {
      continue;
    }
    let result;
    try {
      result = procRun(["git", "-C", entry, "branch", "--show-current"], {
        capture: true,
        timeout: 5,
      });
    } catch (exc) {
      if (exc instanceof ProcError && (exc.code === "ENOENT" || exc.code === "ETIMEDOUT")) {
        continue;
      }
      throw exc;
    }
    if (result.status !== 0) {
      continue;
    }
    const branch = result.stdout.trim();
    const ref = issueTrackerOrNull({ text: branch })?.parseRef(branch);
    if (ref) {
      return ref;
    }
  }
  return "";
}

export type Phase = "research" | "implement" | "test" | "review" | "pr";
export type PhasePath = "spike" | "bounded" | "architectural";

/** What must exist in .werkmeister/notes/ before the first source edit. */
export interface PhaseGate {
  note: "decision" | "finding";
  status?: "decided"; // absent = any non-superseded note of that type
}

export interface WorkTypePlan {
  path: PhasePath;
  phases: Phase[]; // rendered in this order
  gate: PhaseGate | null; // null = no phase gate (standards gate still applies)
  hint: string; // one sentence for the seeded handoff
}

// Work type → the JIT phases, the first phase's exit artifact, and the gate
// that artifact satisfies (docs/jit-context-system.md §5.3, §6).
export const WORK_TYPE_PHASES: Record<string, WorkTypePlan> = {
  feature: {
    path: "architectural",
    phases: ["research", "implement", "test", "review", "pr"],
    gate: { note: "decision", status: "decided" },
    hint: "invoke `w9r-research` first — it ends in a `decision` note the user approves before any code",
  },
  bugfix: {
    path: "bounded",
    phases: ["research", "implement", "test", "pr"],
    gate: { note: "finding" },
    hint: "invoke `w9r-research` first to reproduce and write the root cause to a `finding` note before changing code",
  },
  incident: {
    path: "bounded",
    phases: ["research", "implement", "test", "pr"],
    gate: { note: "finding" },
    hint: "invoke `w9r-research` first to diagnose; the `finding` note is the incident record",
  },
  refactor: {
    path: "bounded",
    phases: ["implement", "test", "review", "pr"],
    gate: null,
    hint: "invoke `w9r-implement` first — the scope is known and standards matter most",
  },
  spike: {
    path: "spike",
    phases: ["research"],
    gate: null,
    hint: "invoke `w9r-research` first to frame the questions; anything built is throwaway and there is no PR",
  },
  "w9r-extension": {
    path: "architectural",
    phases: ["research", "implement", "test", "pr"],
    gate: { note: "decision", status: "decided" },
    hint: "invoke `w9r-research` first — pin the extension's kind, home and proof in a `decision` note the user approves",
  },
};

export const DEFAULT_PLAN: WorkTypePlan = {
  path: "architectural",
  phases: ["research", "implement", "test", "review", "pr"],
  gate: null,
  hint: "invoke `w9r-research` first",
};

/** The plan for a free-text work type; unknown (or "Other") → {@link DEFAULT_PLAN}. */
export function planFor(workType: string): WorkTypePlan {
  const key = workType.trim().toLowerCase();
  return Object.hasOwn(WORK_TYPE_PHASES, key) ? WORK_TYPE_PHASES[key] : DEFAULT_PLAN;
}
const WORK_TYPES: string[] = Object.keys(WORK_TYPE_PHASES);

export const _WIZARD_PROMPTS: readonly PromptSpec[] = [
  {
    // Pattern and placeholder come from the configured tracker: see wizardPrompts().
    key: "issue_id",
    label: "Issue",
    help:
      "Issue ID in the project's issue tracker. The issue is fetched and stored in " +
      "the workspace; empty fields are filled from it.",
    defaultFn: (ws) => scrapeIssueId(ws),
  },
  {
    // After issue_id: the wizard defaults it from the ref's project; shown only with projects (wizardPrompts()).
    key: "project",
    label: "Project",
    help:
      "The project whose tracker holds the issue (projects: in ~/.werkmeister/config.yaml). " +
      "Blank picks the one whose scope holds the issue, else the project the chosen repos are " +
      "mapped to, else the default project.",
    choicesFn: () => loadProjects().map((p) => p.name),
    defaultFn: () => defaultProject()?.name ?? "",
  },
  {
    key: "feature",
    label: "Feature name",
    help:
      "Lowercase, hyphen-separated. Drives workspace slot routing via the X-Feature cookie. " +
      `No feature = no ${COMPOSE_FILE} / werkmeister-context.md.`,
    acceptEmpty: false,
    recommended: true,
    pattern: "^[a-z0-9]+(-[a-z0-9]+)*$",
    placeholder: "mdx-blog",
    defaultFn: (ws) => defaultFeatureFromDir(path.basename(ws)),
  },
  {
    key: "work_type",
    label: "Work type",
    help:
      "What kind of work this is; selects the phase sequence and the " +
      "pre-implementation gate in AGENTS.md. Types from `~/.werkmeister/workflows/` and " +
      "repos' `.werkmeister/workflows/` are listed too.",
    acceptEmpty: false,
    // Lowercase-hyphen, not the built-ins: a workflow on a repo branch isn't in the choices (SW-1077).
    pattern: "^[a-z0-9]+(-[a-z0-9]+)*$",
    default: "feature",
    choicesFn: () => [...new Set([...WORK_TYPES, ...listWorkflowTypes()])],
  },
  {
    key: "context_strategy",
    label: "Workflow",
    help:
      "Which context layer init-workspace generates: icm (staged folders the agent walks by itself; " +
      "the supported strategy) or jit (experimental: w9r-* skills, hooks, notes).",
    pattern: "^(" + STRATEGY_IDS.join("|") + ")$",
    default: STRATEGY_IDS[0],
    choicesFn: () => [...STRATEGY_IDS],
    // SW-518: JIT is experimental; the stored value stays `jit`.
    choiceLabelsFn: () => ({ jit: "jit (experimental)" }),
  },
  {
    key: "harness",
    label: "Harness",
    help:
      "Which agent harness reads this workspace: claude (Claude Code: AGENTS.md with a one-line CLAUDE.md import, .claude/, hooks), " +
      "mcp (any harness with MCP and skills: AGENTS.md, .agents/skills, no hooks) " +
      "or codex (Codex CLI: AGENTS.md, .agents/skills, .codex/hooks.json, .codex/config.toml).",
    pattern: "^(" + HARNESS_IDS.join("|") + ")$",
    default: HARNESS_IDS[0],
    choicesFn: () => [...HARNESS_IDS],
  },
  {
    key: "autonomous",
    label: "Autonomous run",
    help:
      "Off by default. On: an icm run goes from stage 01 to `werkmeister pr open` with one human check " +
      "(each stage self-checks; the agent then asks the person to approve the PR file), and .claude/settings.json " +
      "allows the git, werkmeister, docker, gh, node and python3 calls a headless session needs. " +
      "The person reviews the PR; `werkmeister pr gate` still applies.",
    boolean: true,
  },
  {
    key: "model",
    label: "Model",
    help:
      "Model tier (small, mid, frontier, advanced_frontier) or an explicit model (alias or full id); " +
      "empty = the default tier from `models.default_tier` in ~/.werkmeister/config.yaml (frontier). " +
      "The resolved model is written to workspace.yml and .claude/settings.json and passed to every session start. " +
      "mid suits mechanical jobs (lint passes, renames).",
    // One token, not an alias list: Claude Code's aliases change, and a bad value fails on first use.
    pattern: "^[A-Za-z0-9][A-Za-z0-9._/\\[\\]-]*$",
    placeholder: "frontier",
  },
  {
    key: "auto_stop",
    label: "Auto-stop on session end",
    help:
      "On by default for autonomous workspaces, off otherwise. On: when a Claude session in the workspace ends and no other one is open " +
      "there, a SessionEnd hook runs `werkmeister internal session-end`, which stops this feature's " +
      "containers (slot and volumes kept; `werkmeister feature up` resumes). Shared infra is never stopped.",
    boolean: true,
  },
  {
    key: "services",
    label: "Services to run locally",
    help: "Services to run locally with hot-reload; the rest fall through to k8s port-forwards.",
    multi: true,
    choicesFn: () => Object.keys(loadSandboxServiceConfigs()[0]).sort(),
    choiceGroupsFn: () =>
      Object.fromEntries(
        Object.entries(loadSandboxServiceConfigs()[0]).map(([name, svc]) => [
          name,
          String(svc?.repo ?? "other"),
        ]),
      ),
  },
  {
    key: "labels",
    label: "Labels",
    help: "Comma-separated free-form tags for filtering workspaces in the dashboard search.",
    multi: true,
  },
  {
    key: "group",
    label: "Grouped PR members",
    help:
      "Comma-separated issue keys this workspace's PR also covers, led by its issue: one PR, " +
      "one commit per ticket. Blank for a one-ticket PR.",
    multi: true,
  },
  {
    key: "test_path",
    label: "Feature test path",
    help: "URL path for the feature entry point, appended to the routed host.",
    pattern: "^/\\S*$",
    placeholder: "/products/foo",
  },
  {
    key: "task",
    label: "Task title",
    help: "Short title for the Current Task section. Defaults to the feature name in words.",
    defaultFn: (ws) => slugToTask(path.basename(ws)),
  },
  {
    key: "description",
    label: "Description",
    help:
      "1-2 sentences on what the feature does and the user-visible outcome; " +
      "rendered under Current Task in AGENTS.md.",
    placeholder: "Adds an MDX-powered blog index under /blog.",
  },
  {
    key: "starting_prompt",
    label: "Starting prompt",
    help:
      "The first instruction to hand the agent in this workspace; " +
      "persisted to .werkmeister/workspace.yml.",
    multiline: true,
    refinable: true,
    refineInstruction:
      "Rewrite the user's text as a clear, specific, actionable starting instruction for a coding agent " +
      "beginning a development task, preserving the user's intent. The rewritten instruction must state " +
      "the goal — the desired end state and why it matters — and must include explicit acceptance criteria: " +
      "a checklist of concrete, verifiable conditions that define when the task is done. Derive the goal and " +
      "acceptance criteria from the user's text wherever possible; for any that cannot be confidently derived, " +
      "the rewritten instruction must direct the agent to ask the user to supply them before proceeding, " +
      "rather than guessing.",
  },
];

export interface PromptSpecOptions {
  /**
   * `false` skips every prompt's `defaultFn` (static `default`s still apply). Those
   * derive from *workspaceRoot* — the issue default even scans its subdirectories
   * with `git` — so a caller whose root isn't the new workspace (the create form,
   * built against `$HOME`) opts out.
   */
  defaults?: boolean;
}

/** Serialise one PromptSpec to a JSON-ready entry, resolved against the workspace. */
export function promptEntry(
  spec: PromptSpec,
  workspaceRoot: string,
  resolved: Record<string, string>,
  opts: PromptSpecOptions = {},
): PromptEntry {
  const entry: PromptEntry = {
    key: spec.key,
    label: spec.label,
    help: spec.help,
    accept_empty: spec.acceptEmpty ?? true,
    multi: spec.multi ?? false,
    recommended: spec.recommended ?? false,
    default:
      spec.defaultFn && opts.defaults !== false
        ? spec.defaultFn(workspaceRoot)
        : (spec.default ?? ""),
    resolved: spec.key in resolved,
    resolved_value: spec.key in resolved ? resolved[spec.key] : null,
  };
  if (spec.multiline) {
    entry["multiline"] = true;
  }
  if (spec.boolean) {
    entry["boolean"] = true;
  }
  if (spec.refinable) {
    entry["refinable"] = true;
    if (spec.refineInstruction) {
      entry["refine_instruction"] = spec.refineInstruction;
    }
  }
  if (spec.pattern) {
    entry["pattern"] = spec.pattern;
  }
  if (spec.placeholder) {
    entry["placeholder"] = spec.placeholder;
  }
  if (spec.choicesFn) {
    entry["choices"] = spec.choicesFn();
  }
  if (spec.choiceLabelsFn) {
    entry["choice_labels"] = spec.choiceLabelsFn();
  }
  if (spec.choiceGroupsFn) {
    // choice → group inverted to group → choices, groups sorted by name.
    const groups: Record<string, string[]> = {};
    const byChoice = spec.choiceGroupsFn();
    for (const choice of entry["choices"] ?? Object.keys(byChoice)) {
      (groups[byChoice[choice] ?? "other"] ??= []).push(choice);
    }
    entry["choice_groups"] = Object.fromEntries(
      Object.entries(groups).sort(([a], [b]) => a.localeCompare(b)),
    );
  }
  return entry;
}

/**
 * `_WIZARD_PROMPTS` with the issue prompt's examples: the projects' trackers', else every tracker's.
 * The issue prompt takes any text: which tracker validates it isn't known until the project
 * is (SW-104). With no projects there is no project prompt.
 */
export function wizardPrompts(): PromptSpec[] {
  const projects = loadProjects();
  // No projects: no project to pick, and an issue fails at create naming `werkmeister project add`.
  const ids = projects.length ? projects.map((p) => p.tracker) : TRACKER_IDS;
  const examples = [...new Set(ids.map((id) => trackerById(id).refExample))];
  return _WIZARD_PROMPTS.flatMap((spec) =>
    spec.key === "project" && !projects.length
      ? []
      : [spec.key === "issue_id" ? { ...spec, placeholder: examples.join(" or ") } : spec],
  );
}

/** Serialise {@link wizardPrompts} to JSON-ready data for external drivers. */
export function buildPromptSpec(
  workspaceRoot: string,
  resolved: Record<string, string>,
  opts: PromptSpecOptions = {},
): PromptSpecJson {
  return {
    workspace_root: workspaceRoot,
    workspace_name: path.basename(workspaceRoot),
    prompts: wizardPrompts().map((spec) => promptEntry(spec, workspaceRoot, resolved, opts)),
  };
}

/** Convert a workspace dir name into a human-readable task hint. */
export function slugToTask(workspaceName: string): string {
  let parts = workspaceName.split("-");
  if (
    parts.length &&
    parts[0].length === 4 &&
    [...parts[0].toLowerCase()].every((c) => "0123456789abcdef".includes(c))
  ) {
    parts = parts.slice(1);
  }
  return parts.length
    ? parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(" ")
    : workspaceName;
}

/**
 * Load services and repos config from services.yaml. Both may be empty. With *workspaceRoot*, each
 * of its worktrees' branch fragments is merged over the services, and each repo's `services` list
 * gains the services its branch adds, so a branch-only service reads as it will after merge (SW-1272).
 */
export function loadSandboxServiceConfigs(workspaceRoot?: string): [ServicesConfig, ReposConfig] {
  let services: ServicesConfig;
  let repos: ReposConfig;
  try {
    [services, repos] = [loadServices(), loadReposConfig()];
  } catch {
    return [{}, {}];
  }
  if (!workspaceRoot) return [services, repos];
  const overlaid = workspaceServices(services, workspaceRoot);
  const withBranch = { ...repos };
  for (const [id, svc] of Object.entries(overlaid)) {
    const repo = svc.repo;
    if (!repo || services[id]) continue;
    withBranch[repo] = {
      ...withBranch[repo],
      services: [...(withBranch[repo]?.services ?? []), id],
    };
  }
  return [overlaid, withBranch];
}

// ---------------------------------------------------------------------------
// The full spec (wizard prompts + `repos`)
// ---------------------------------------------------------------------------

/**
 * `repos` is a workspace-creation prompt, not an init-workspace one, so it is
 * not in `_WIZARD_PROMPTS`; the terminal wizard and the browser form both splice this one spec in after `services`.
 */
export const REPOS_PROMPT: PromptSpec = {
  key: "repos",
  label: "Extra repos",
  help:
    "Extra repos to create worktrees for. The final set is the union of " +
    "these and the repos owning the services selected above.",
  multi: true,
  choicesFn: () => Object.keys(loadReposConfig()).sort(),
};

/**
 * Resolve inputs and build the prompt spec `werkmeister workspace new` presents:
 * `_WIZARD_PROMPTS` with {@link REPOS_PROMPT} spliced in after `services`.
 *
 * Callers that print the result as JSON on stdout must silence stdout
 * diagnostics themselves — `loadConfigFile` reports through the ambient
 * reporter.
 */
export function computePromptSpec(
  args: Record<string, unknown>,
  workspaceRoot: string,
  opts: PromptSpecOptions = {},
): PromptSpecJson {
  return workspacePromptSpec(workspaceRoot, resolveInputs(args, workspaceRoot), opts);
}

/** {@link computePromptSpec} for inputs the caller has already resolved. */
export function workspacePromptSpec(
  workspaceRoot: string,
  resolved: Record<string, string>,
  opts: PromptSpecOptions = {},
): PromptSpecJson {
  const spec = buildPromptSpec(workspaceRoot, resolved, opts);

  // workspaceRoot is only consulted for a spec's defaultFn; REPOS_PROMPT has
  // none, so the value passed here is irrelevant.
  const reposEntry = promptEntry(REPOS_PROMPT, "", resolved);
  const prompts = spec.prompts ?? [];
  if ((reposEntry.choices as string[]).length) {
    let servicesIdx = prompts.findIndex((p) => p.key === "services");
    if (servicesIdx === -1) {
      servicesIdx = prompts.length - 1;
    }
    prompts.splice(servicesIdx + 1, 0, reposEntry);
  }
  // SW-925: the project is asked once the repos are known, so it can default to their mapped project.
  const projectIdx = prompts.findIndex((p) => p.key === "project");
  if (projectIdx !== -1) {
    const [project] = prompts.splice(projectIdx, 1);
    const after = prompts.findIndex((p) => p.key === "repos");
    const at = after !== -1 ? after : prompts.findIndex((p) => p.key === "services");
    prompts.splice(at !== -1 ? at + 1 : projectIdx, 0, project);
    const mapped = repoProjectDefault(resolved);
    if (mapped) project.default = mapped;
  }
  spec.prompts = prompts;
  return spec;
}

/**
 * The project the chosen repos (`repos` and the services' repos) are mapped to with `repos:` in
 * `projects:`, as a default for the create form's project field. Empty when an issue
 * or a project is already given, when no project maps them, or when they map to more than one
 * (creating the workspace then fails, naming each repo's project).
 *
 * @param resolved - The form's answers so far: `repos` and `services` as comma-separated names,
 *   and `issue_id` / `project` when set.
 * @returns A project name from `projects:` in config.yaml, or "".
 *
 * @example
 * ```ts
 * import { repoProjectDefault } from "werkmeister-core/sdk";
 *
 * console.log(repoProjectDefault({ repos: "code-practice-test" }) || "the default project");
 * ```
 */
export function repoProjectDefault(resolved: Record<string, string>): string {
  if (resolved.issue_id || resolved.project) return "";
  try {
    const [repos] = resolveRepos(resolved.repos, resolved.services, loadServices());
    return projectForRepos(repos)?.name ?? "";
  } catch {
    // A conflict or an unreadable registry: only the prefill is skipped; create reports a conflict.
    return "";
  }
}

// The .env quoting moved to env_file.ts (SW-221); its importers still find it here.
export { quoteEnvValue, unquoteEnvValue } from "./env_file.js";
