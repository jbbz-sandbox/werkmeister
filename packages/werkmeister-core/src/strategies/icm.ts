/**
 * The `icm` context strategy: a staged-folder pipeline the agent walks by
 * itself (docs/context-strategies.md), with no notes. `AGENTS.md` routes,
 * `CONTEXT.md` shows the pipeline, `BRIEF.md` is the operator's,
 * `_shared/standards.md` points at the standards tree, `_shared/issues-report.md`
 * says where to file issues, and each `stages/NN_<name>/CONTEXT.md` is one
 * stage's contract. Its hooks (hooks_gen.ts) are the PR guard and the standards
 * gate, which puts a standard's full text in front of the model at the first
 * edit it governs (gate.ts, SW-1535).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { stringify as stringifyYaml } from "yaml";
import { candidateServiceNames, stageTextBlocks } from "../archetypes.js";
import { COMPOSE_FILE } from "../compose_file.js";
import { IDLE_SERVICE_TYPES, loadArchetypes } from "../config.js";
import { DOT_DIR, logsDir } from "../dot_dir.js";
import { main as gateMain, resetSessionState } from "../gate.js";
import { standardsDirPath, standardsDirProblem } from "../global_config.js";
import { writeIcmHooks, writeWorkspaceSettings } from "../harness/claude/hooks_gen.js";
import { harnessLayoutFor, writeHarnessHooks } from "../harness/layout.js";
import { BUILD_STAGES, HANDOVER_PHRASE } from "../icm_stage.js";
import { issueIdOfMeta, issueTrackerOrNull } from "../issue_tracker.js";
import { buildIssuesReportMd } from "../issues_report.js";
import { buildPrRulesMd, CHAT_APPROVAL } from "../pr_rules.js";
import { info, success, warn } from "../reporter.js";
import { deferMachineSteps, RUN_LIMITS } from "../run_start.js";
import {
  buildIcmStandardsManifest,
  exceptSuffix,
  loadStandardsModules,
  type ResolvedStandards,
  repoDirs,
  resolveStandards,
} from "../standards.js";
import { repoRel } from "../workspace_layout.js";
import {
  _INPUT_FIELDS,
  isTrue,
  loadConfigFile,
  loadSandboxServiceConfigs,
  readWorkspaceField,
} from "../workspace_prompts.js";
import { skillsSourceDir } from "../workspace_skills.js";
import { stageDecisions } from "./icm_decisions.js";
import {
  ALLOWED_GRANTS,
  findWorkflow,
  loadWorkflow,
  readWorkflowLock,
  sharedRoots,
  TEMPLATE_CHANGED,
  USER_GRANTS,
  WORKFLOW_LOCK,
  WorkflowError,
  workflowCandidates,
  workflowLock,
  writeWorkflowLock,
} from "./icm_external.js";
import {
  askLine,
  HANDOVER_STAGE,
  handoffLine,
  ICM_TEMPLATES,
  type IcmVars,
  NEXT_STAGE,
  prDir,
  proposeDir,
  SELF_CHECK,
  type Stage,
  stageDirs,
  templateFor,
} from "./icm_templates.js";
import { renderIssueRef } from "./issue_section.js";
import type { ContextStrategy, InitContext } from "./types.js";

const PONYTAIL_ROW =
  "| ponytail | invoke the `w9r-ponytail` skill (vendored into the workspace's skills) before your first code edit; " +
  "if it is not listed, make the smallest change that fully solves the task " +
  "| any code edit |";

interface Resolved extends ResolvedStandards {
  modules: Record<string, Record<string, any>>;
}

function list(s: string | undefined): string[] {
  return (s ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x);
}

/**
 * Stage dirs on disk that this template would not render — a run started under
 * another stage set, e.g. `03_verify`/`04_ship` from before decision 11 renamed
 * them. Rendering over it would add the new dirs beside the old ones (#149).
 */
function foreignStageDirs(root: string, stages: Stage[]): string[] {
  const own = stageDirs(stages);
  let onDisk: string[];
  try {
    onDisk = fs.readdirSync(path.join(root, "stages")).filter((n) => /^\d+_/.test(n));
  } catch {
    return [];
  }
  return onDisk.filter((d) => !own.includes(d)).sort();
}

/**
 * How to reload each service. Container names follow docker-compose.feature.yml.njk
 * (<feature>-<service>); idle types run no watcher, so a restart rebuilds nothing (SW-32).
 */
function restartLine(feature: string, services: string[], workspaceRoot: string): string {
  const [servicesConfig] = loadSandboxServiceConfigs(workspaceRoot);
  const isIdle = (s: string) => IDLE_SERVICE_TYPES.includes(servicesConfig[s]?.type ?? "");
  const names = (list: string[]) => list.map((s) => `\`${feature}-${s}\``).join(", ");
  const restarted = services.filter((s) => !isIdle(s));
  const idle = services.filter(isIdle);
  return [
    restarted.length ? restarted.map((s) => `\`docker restart ${feature}-${s}\``).join(", ") : "",
    idle.length
      ? `${names(idle)} run no watcher, so a restart rebuilds nothing: build and test inside them with \`docker exec\` as \`.werkmeister/werkmeister-context.md\` § Test commands shows`
      : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function vars(ctx: InitContext, stages: Stage[]): IcmVars {
  const dirs = stageDirs(stages);
  const feature = (ctx.meta["FEATURE"] ?? "").trim();
  const services = list(ctx.meta["SERVICES"]);
  const repos = ctx.repos.map(([name]) => name);
  return {
    at: (name) => `../${dirs[stages.findIndex((s) => s.name === name)]}`,
    repos: repos.length
      ? repos.map((r) => `\`../../${repoRel(ctx.workspaceRoot, r)}/\``).join(", ")
      : "the code worktrees in this workspace",
    restart:
      feature && services.length
        ? restartLine(feature, services, ctx.workspaceRoot)
        : "restart whatever serves the change as `.werkmeister/werkmeister-context.md` describes",
    standards: "",
    autonomous: isTrue(ctx.inputs["autonomous"]),
    claude: ["", "claude"].includes(
      String(readWorkspaceField(ctx.workspaceRoot, "harness") ?? "").trim(),
    ),
    group: list(ctx.inputs["group"]),
    questionTool: harnessLayoutFor(ctx.workspaceRoot).questionTool,
    permissionProbe: harnessLayoutFor(ctx.workspaceRoot).permissionProbe,
    gated: harnessLayoutFor(ctx.workspaceRoot).hooks.available !== false,
  };
}

// The same resolution jit's step 5b makes. *quiet*: `feature up` refreshes the manifest every time.
function workspaceStandards(ctx: InitContext, quiet = false): Resolved {
  const modules = loadStandardsModules(null, repoDirs(ctx.workspaceRoot));
  if (!Object.keys(modules).length) {
    if (!quiet)
      warn(
        standardsDirProblem() ||
          `no standard modules found in ${standardsDirPath()} — _shared/standards.md lists none`,
      );
    return { active: [], notActive: [], exceptRepos: {}, modules };
  }
  const [servicesConfig, reposConfig] = loadSandboxServiceConfigs(ctx.workspaceRoot);
  const resolved = resolveStandards(
    ctx.repos.map(([name]) => name),
    servicesConfig,
    reposConfig,
    loadConfigFile(ctx.workspaceRoot, ctx.configOverride, quiet),
    modules,
    list(ctx.meta["SERVICES"]),
  );
  return { ...resolved, modules };
}

const MANIFEST = `${DOT_DIR}/standards.json`;

/** The gate manifest's text, or null when no active standard can trigger the gate. Never a `phase_gate`: icm has no notes to open it. */
function manifestBody(ctx: InitContext): string | null {
  const { active, modules, exceptRepos } = workspaceStandards(ctx, true);
  const except = Object.fromEntries(
    Object.entries(exceptRepos).map(([key, repos]) => [
      key,
      repos.map((repo) => repoRel(ctx.workspaceRoot, repo)),
    ]),
  );
  const manifest = buildIcmStandardsManifest(active, modules, except);
  return active.length > manifest.universal.length
    ? JSON.stringify(manifest, null, 2) + "\n"
    : null;
}

/** Whether the manifest on disk is not *body*; with no body, whether there is one (jit's, say). */
function manifestStale(root: string, body: string | null): boolean {
  return body === null ? fs.existsSync(path.join(root, MANIFEST)) : differs(root, MANIFEST, body);
}

function writeManifest(root: string, body: string | null): void {
  if (body === null) fs.rmSync(path.join(root, MANIFEST), { force: true });
  else writeRel(root, MANIFEST, body);
}

function appliesWhen(meta: Record<string, any>): string {
  const globs: string[] = Array.isArray(meta["applies_to"]) ? meta["applies_to"].map(String) : [];
  if (!globs.length || globs.includes("**/*")) return "any code edit";
  return "editing " + globs.map((g) => `\`${g}\``).join(", ");
}

// The file is tracked in the run's record, so a machine path here would read
// as drift on any other machine (#163); name the root and say how to find it.
function standardsPath(meta: Record<string, any>): string {
  const rel = (from: string) => path.relative(from, meta["path"]).split(path.sep).join("/");
  // A repo's own module is in that repo's worktree, which the workspace has.
  if (meta["repo"]) return `${meta["repo"]}/${rel(path.resolve(meta["root"], "..", ".."))}`;
  return `<standards_dir>/${rel(standardsDirPath())}`;
}

function renderStandards(r: Resolved): string {
  const lines = [
    "# Coding standards (factory)",
    "",
    "Read from their one home, not copied. Load only the rows a stage's contract names.",
    "",
    "| Standard | Read | Applies when |",
    "|---|---|---|",
    ...r.active.map(
      (d) =>
        `| ${d} | \`${standardsPath(r.modules[d])}\` | ${appliesWhen(r.modules[d])}${exceptSuffix(r.exceptRepos[d])} |`,
    ),
    PONYTAIL_ROW,
    "",
    "`<standards_dir>` is this machine's standards tree: `werkmeister standards check` prints its path " +
      "(`overrides.standards_dir` in `werkmeister machine config`), and `werkmeister machine setup` grants Claude Code read access to it.",
    "",
  ];
  if (r.notActive.length) {
    lines.push(`Not applicable to this workspace (do not load): ${r.notActive.join(", ")}.`, "");
  }
  return lines.join("\n");
}

function standardsRef(tier: Stage["standards"], r: Resolved): string {
  if (tier === "none") return "";
  const rows =
    tier === "all" ? [...r.active, "ponytail"] : tier.filter((d) => r.active.includes(d));
  if (!rows.length) return "";
  return `- Reference (every run): \`../../_shared/standards.md\` — rows ${rows.map((d) => `\`${d}\``).join(", ")}`;
}

// The first stage's start is the one point no code observes, so its contract runs the move (SW-27).
// SW-500: its allow rule matches only the bare command; a chained call went to auto mode, which denied it.
// SW-515: a denied start skipped the fast-forward, and research ran on a stale tree.
const START_ISSUE =
  'Run `werkmeister issue start` alone, as its own Bash call: no `cd`, pipe, redirect or other command around it (the cwd is already the workspace), so its allow rule matches. If the call is denied anyway (a permission or auto-mode refusal), do not carry on: write the denial and its message into this stage\'s output, stop, and tell the person to run `werkmeister issue start` in this workspace before anything is drafted. It moves the issue, and each `group:` member, to In Progress, and does nothing when the issue is already past that or the tracker refuses. It also fetches each code worktree\'s base and fast-forwards a branch with no commits of its own; read its `Worktree:` lines. Also read its `CLI:` line: if the installed werkmeister is stale, never run the fix it prints (it changes the shared checkout). Put that command on its own line in your reply, then ask through AskUserQuestion before step 1, with two options: "you run it in your own terminal" (from outside this workspace) and "proceed on the stale CLI and re-check before the next stage". After the person has run it, re-run `werkmeister issue start` the same way and ask again if it still reads stale. If it could not check, carry on, but re-run `werkmeister issue start` the same way before the next stage; stop there if it still could not check, and ask the same way if it reads stale.';

// SW-345: BRIEF.md held only its placeholder until stage 04, so every self-check had nothing to check against.
const WRITE_BRIEF =
  "If `../../BRIEF.md` has no `## Acceptance criteria` section, write `## Goal`, `## Acceptance criteria` (a `- [ ]` list, each with how it is checked) and `## Open questions` into it now, from the issue (`werkmeister issue view`) or else the starting prompt, before step 1: later stages settle their scope from that list. " +
  // SW-374: "regenerate this workspace's file" cannot run mid-run: init rewrites the contracts and the installed CLI predates the change.
  // SW-414: no werkmeister file names in a generic template (SW-143).
  "For a change to text a generator writes, the criterion is a fixture run of the built generator showing the new text; regenerating this workspace's own copy is a post-release check, not a criterion. " +
  // SW-996: sw-779's "the real ~/.werkmeister/metrics/ is unchanged" contradicted the run limits and was denied.
  "Never write a criterion that reads or lists the real `~/.werkmeister`: the run may not read it. Prove a write lands only under the test's temporary HOME with a test assertion (the written path is under it). " +
  // SW-1210: sw-1195 answered "no changeset"; the gate's release check then refused it.
  "When the repo's `Release check:` in `../../.werkmeister/werkmeister-context.md` is `changeset status`, a question on whether the change needs a release entry offers two answers, an empty changeset (`changeset add --empty`: no release) or a patch or minor entry, never none: that check fails on a changed package with no changeset.";

// SW-275: SW-257's brief said "test-only" but the cause was in production code; with no rule the run stopped to ask.
const OUT_OF_SCOPE =
  "If this stage finds the root cause, or the change the issue needs, outside the brief's stated scope: record it in this stage's output, carry on with the smallest change that reaches it, and list it first under `## Recommendations for reviewer`. Do not stop to ask.";

// SW-1421: sw-1364 read the real env.sh for its exports, then its comment and changeset named one env.sh never writes.
const GENERATED_FILE_SOURCE =
  "To learn what a generated file under `~/.werkmeister` holds (`env.sh`, `config.yaml`, the Caddyfile …), read its generator in the werkmeister source (for `env.sh`, `_ENV_MAP` in `packages/werkmeister-core/src/global_config.ts`) or generate one under a temp HOME; never read the person's real file. A code comment or release note (a changeset, in changesets repos) that says what such a file holds cites the generator's file:line.";

// SW-1641: sw-1588's research read the real services.yaml; the rule stood only inside step 0. home_guard.ts refuses it too.
const HOME_READS =
  "Never read the person's real `~/.werkmeister`, with a shell command or a tool: a hook refuses it. To learn what is configured, read the repo's own `.werkmeister/services.yaml`, run `werkmeister project list` or `werkmeister machine config` (it masks secrets, so a run may use it, `--show` included), or ask the person.";

// SW-1687: shell output (source, docs, contracts, tickets) took 100K to 340K tokens of a run; the rule stood only in the test steps.
const LONG_OUTPUT =
  "Long command output (source files, docs, contracts, ticket text, test logs) goes to a file: read back only the part you need. Send broad reading or measuring to a subagent.";
const GROUP_READS =
  "In a grouped PR, read one ticket's code at a time, not the whole group's up front.";

/** Step 0 of the first stage: start the issue when there is one, then fill the brief. */
function firstStep(hasIssue: boolean): string {
  const brief = `${WRITE_BRIEF} ${OUT_OF_SCOPE} ${GENERATED_FILE_SOURCE}`;
  return hasIssue ? `${START_ISSUE} Then: ${brief}` : brief;
}

/** The heading of a contract's service stage text; workflow export drops the section (SW-190). */
const SERVICES_SECTION = "## For this workspace's services";

/**
 * The workspace's service stage text per role (archetypes.ts `stageTextBlocks`). Also run by init before
 * it writes a file, so a malformed or over-long entry fails there as `[err]`.
 */
export function workspaceStageText(
  repoNames: string[],
  localServices: string[],
  workspaceRoot: string,
) {
  const [servicesConfig, reposConfig] = loadSandboxServiceConfigs(workspaceRoot);
  return stageTextBlocks(
    candidateServiceNames(repoNames, reposConfig, localServices),
    servicesConfig,
    loadArchetypes(),
  );
}

function renderContract(
  dir: string,
  stage: Stage,
  v: IcmVars,
  step0 = "",
  serviceText = "",
  beforeBuild = false,
): string {
  const c = stage.contract(v);
  let selfCheck = c.selfCheck ?? SELF_CHECK;
  if (beforeBuild && v.claude)
    selfCheck = selfCheck.includes(NEXT_STAGE)
      ? selfCheck.replace(NEXT_STAGE, HANDOVER_STAGE)
      : `${selfCheck} ${HANDOVER_STAGE}`;
  return [
    `# ${dir} — ${stage.job}`,
    "",
    c.oneJob,
    "",
    "## Inputs",
    ...c.inputs.map((i) => `- ${i}`),
    ...(v.standards ? [v.standards] : []),
    "",
    `Do NOT load: ${c.doNotLoad}`,
    ...(step0 ? [HOME_READS] : []),
    LONG_OUTPUT,
    ...(v.group.length ? [GROUP_READS] : []),
    "",
    "## Process",
    // Step 0, so the contracts' own "steps 1–3" references keep their numbers.
    ...(step0 ? [`0. ${step0}`] : []),
    ...c.process.map((p, i) => `${i + 1}. ${p}`),
    "",
    ...(serviceText ? [SERVICES_SECTION, "", serviceText, ""] : []),
    "## Outputs",
    ...c.outputs.map((o) => `- ${o}`),
    "",
    "## Pre-approved",
    ...(stage.grants ?? []).map((g) =>
      g.endsWith(":*") ? `- \`werkmeister ${g.slice(0, -2)} …\`` : `- \`werkmeister ${g}\``,
    ),
    "- Every other command asks. Read files with Read, and write every file, stage outputs included, with Write or Edit, never `cat >` or any heredoc: an ask or deny rule can match a command the text only quotes, and an unattended run then waits (SW-1721); never a `python3` heredoc or `python3 -c`, which no run pre-approves (SW-807). Edit code with Edit or Write, never a `perl -pi` or `sed -i` substitution (a `|` delimiter or a `$` in a shell-quoted replacement mangles the file, SW-1278); sed only for a one-line literal edit of a non-code file outside the code worktrees. A hook refuses `sed -i`, `perl -pi`, `cp`, `mv` and shell redirects into a code worktree (SW-1357). `git -c …` is denied (in an interactive workspace it asks): run plain `git -C <worktree> …`.",
    `- ${handoffLine(v.questionTool)}`,
    "",
    ...(v.autonomous
      ? ["## Self-check", selfCheck]
      : ["## Human check", c.humanCheck, "", askLine(v.questionTool, false, beforeBuild)]),
    "",
  ].join("\n");
}

function renderClaudeMd(ctx: InitContext, stages: Stage[]): string {
  const dirs = stageDirs(stages);
  const v = vars(ctx, stages);
  return [
    `# Workspace: ${ctx.workspaceName}`,
    "",
    ctx.task,
    "",
    ...(ctx.issue ? [renderIssueRef(ctx.issue)] : []),
    "Read this file, then `CONTEXT.md`, then only the one stage `CONTEXT.md` the routing table sends you to. Nothing else up front.",
    "",
    "## Where things live",
    "",
    "| Path | Holds |",
    "|---|---|",
    "| `BRIEF.md` | the run's input: goal, acceptance criteria, open questions |",
    ...(ctx.issue?.fetchedAt
      ? [
          "| `.werkmeister/issue.md` | the issue as fetched at creation; refresh with `werkmeister workspace init --refresh-issue` |",
        ]
      : []),
    "| `CONTEXT.md` | the pipeline in one screen |",
    "| `stages/NN_*/` | one stage each: `CONTEXT.md` (contract) + `output/` (this run's artifacts) |",
    "| `_shared/` | factory: the coding standards and `issues-report.md` (fix a bug here or file an issue — bug, feature or task — and how), same every run |",
    ...ctx.repos.map(
      ([name, branch]) =>
        `| \`${repoRel(ctx.workspaceRoot, name)}/\` | code worktree${branch ? `, branch \`${branch}\`` : ""} |`,
    ),
    // SW-1703: a commit and a rebase meant for a worktree ran in this folder; the shared branch name hid it.
    "| git commands | this folder and each worktree are separate repos on a branch of the same name, so every git command that changes something names its repo: `git -C <worktree path>`, or this folder's path for the record |",
    "| this folder's git branch | the run's record (contracts + stage outputs): commit it; `werkmeister pr open` and `werkmeister workspace close` push it; never open a PR from it or merge it |",
    "| `.werkmeister/werkmeister-context.md` | generated infra facts: how to validate, test command, ports, container names |",
    `| \`.werkmeister/*.yml\`, \`${COMPOSE_FILE}\`, \`.env\` | generated by \`werkmeister\`; do not hand-edit |`,
    "",
    `\`werkmeister feature up\` is safe here. Do not rerun \`werkmeister workspace init\` unless you mean to regenerate this file and the stage contracts. To reload code after an edit, ${v.restart}.`,
    "",
    "## Route by what just happened",
    "",
    "| If | Go to | Stop when |",
    "|---|---|---|",
    ...stages.map(
      (s, i) =>
        `| ${i === 0 ? "starting the run" : (s.enter ?? enterRow(stages[i - 1], dirs[i - 1], v.autonomous))} | \`stages/${dirs[i]}/CONTEXT.md\` | ${v.autonomous ? "`output/` written and self-checked" : "a person has read `output/`"} |`,
    ),
    "| asked to open or create a PR — including `/create-pr` or `finishing-a-development-branch` | `_shared/pr-rules.md`, then `werkmeister pr open` (rule 5: `pr watch` is the auto-fix) | PR URL is in the PR file |",
    "| a PR merged or released, or asked to close out | `werkmeister pr status`, then the werkmeister `postmortem` skill (writes `postmortem.md`), then ask the person before `werkmeister workspace close` | `postmortem.md` written, then closed out after the person says yes |",
    "| asked for status | `ls stages/*/output/` | report which stages hold artifacts |",
    "| containers / ports / routing broken | `.werkmeister/werkmeister-context.md` | — |",
    "| you hit a bug or need to log a feature/task — in the `werkmeister` tool or in a repo's code | `_shared/issues-report.md`: if this workspace's changes caused a bug, fix it here; otherwise file an issue where it belongs | fixed, or issue URL reported to the person |",
    "",
    ...(v.autonomous ? stopPoints(stages, v.claude) : ONE_RULE),
    "",
  ].join("\n");
}

function enterRow(prev: Stage, dir: string, autonomous: boolean): string {
  if (prev.gate)
    return `\`stages/${dir}/output/${prev.gate}\` reads \`status: decided\` — the flip *is* the approval, do not ask again`;
  return `\`${dir}\` output ${autonomous ? "self-checked" : "approved"}`;
}

const ONE_RULE = [
  "## The one rule",
  "",
  `Nothing moves to the next stage until a person has read — and edited if needed — the previous stage's \`output/\`. The next stage reads whatever is there. The person's edit (a \`decided\` status, or a "proceed" or "continue" after a gate) is the approval; never ask them to confirm it a second time. ${CHAT_APPROVAL}`,
];

// `autonomous` (#175): the person's review moves to the PR, so these replace the one rule.
function stopPoints(stages: Stage[], claude?: boolean): string[] {
  return [
    "## Stop points",
    "",
    "Walk every stage without stopping: each stage's self-check is its approval, except the PR file's, which the person gives. Stop only at:",
    "",
    proposeDir(stages)
      ? "1. each PR file's approval, then the PR URL from `werkmeister pr open`"
      : "1. the last stage's `output/` written",
    "2. a question only a person can answer",
    "3. a gate failure outside this issue's scope",
    "",
    ...(claude && stages.some((s, i) => i > 0 && BUILD_STAGES.includes(s.name))
      ? [
          `One more: at the end of the stage before the build, commit and end your turn, and ${HANDOVER_PHRASE} (SW-1708).`,
          "",
        ]
      : []),
    "The gate (`werkmeister pr gate`: tests, clean worktree, exercise PASS, release check) still applies; `skip_tests` only for a service this workspace doesn't run, with the reason.",
  ];
}

function renderPipeline(ctx: InitContext, stages: Stage[]): string {
  const dirs = stageDirs(stages);
  return [
    `# ${ctx.workspaceName} — the pipeline`,
    "",
    `| Stage | Job | Output | ${isTrue(ctx.inputs["autonomous"]) ? "Self-check" : "Human check"} |`,
    "|---|---|---|---|",
    ...stages.map((s, i) => `| \`${dirs[i]}\` | ${s.job} | ${s.writes} | ${s.check} |`),
    "",
    "Factory (stable, every run): `_shared/standards.md`, `_shared/issues-report.md`",
    "Product (new each run): each stage's `output/`, plus the commits in the code worktrees",
    "",
    "Status is whatever exists: a stage is COMPLETE when its `output/` holds a real artifact — `.gitkeep` does not count.",
    "",
  ].join("\n");
}

const NO_PROMPT =
  "_No starting prompt was given. Write the goal, acceptance criteria and open questions here before starting the first stage._";
const READ_ISSUE =
  "_Read `.werkmeister/issue.md`, then write the goal, acceptance criteria and open questions here before starting the first stage._";

/** A brief nobody has touched: what renderBrief wrote with no issue and no prompt. */
export const PLACEHOLDER_BRIEF_RE =
  /^---\nsource: \.(?:sandbox|werkmeister)\/workspace\.yml \(starting_prompt\)\n---\n\n# Brief: [^\n]*\n\n_No starting prompt was given\. [^\n]*_\n$/; // name-check: ignore

// SW-235: the distill phrases open questions for a person to answer; an autonomous run has none to ask.
const ASK_A_PERSON_RE =
  /(?<=[.?!]) +(?:Ask|Confirm with|Check with) the (?:user|person)\b[^\n.?!]*[.?!]?/g;
const DECIDE_OPEN_QUESTIONS =
  "Nobody is asked during this run: decide each question yourself per the run limits, and record the choice and why under `## Recommendations for reviewer`. " +
  // SW-801: sw-789 asked about a question no option settled, then tried to flip it unanswered; the classifier blocked the flip.
  "When no option meets the acceptance criteria, or the issue says to ask the person, leave that question `proposed` and ask: that is a stop point, and a question put to the person is flipped only by their answer.";

function settleOpenQuestions(prompt: string): string {
  return prompt.replace(
    /^#+ Open questions\n[\s\S]*?(?=\n+#+ |$(?![\s\S]))/m,
    (section) => `${section.replace(ASK_A_PERSON_RE, "")}\n\n${DECIDE_OPEN_QUESTIONS}`,
  );
}

// SW-308: the brief ends with the one canonical `## Run limits`; drop a copy the prompt or description brought along
// (up to the next heading of the same or higher level, or the end).
const RUN_LIMITS_SECTION_RE = /^(#{1,2}) Run limits[^\n]*\n[\s\S]*?(?=^#{1,2} |(?![\s\S]))/gim;
const dropRunLimits = (text: string) => text.replace(RUN_LIMITS_SECTION_RE, "").trim();

function renderBrief(ctx: InitContext): string {
  const autonomous = isTrue(ctx.inputs["autonomous"]);
  const raw = (ctx.inputs["starting_prompt"] ?? "").trim();
  const prompt = autonomous ? dropRunLimits(deferMachineSteps(settleOpenQuestions(raw))) : raw;
  const description = autonomous
    ? dropRunLimits(ctx.inputs["description"] ?? "")
    : (ctx.inputs["description"] ?? "").trim();
  const copy = !!ctx.issue?.fetchedAt;
  const limits = autonomous ? ["## Run limits", "", RUN_LIMITS, ""] : [];
  if (!ctx.issue || (!copy && !description && !prompt)) {
    // Unchanged from before the issue copy existed; with no copy yet, still the placeholder --refresh-issue rebuilds.
    return [
      "---",
      "source: .werkmeister/workspace.yml (starting_prompt)",
      "---",
      "",
      `# Brief: ${ctx.task}`,
      "",
      prompt || NO_PROMPT,
      "",
      // Never on the placeholder: PLACEHOLDER_BRIEF_RE must still match it.
      ...(prompt ? limits : []),
    ].join("\n");
  }
  return [
    "---",
    `source: .werkmeister/workspace.yml (description, starting_prompt)${copy ? ", .werkmeister/issue.md" : ""}`,
    "---",
    "",
    `# Brief: ${ctx.task}`,
    "",
    renderIssueRef(ctx.issue),
    ...(description ? [description, ""] : []),
    ...(prompt ? [prompt, ""] : []),
    ...(copy && !description && !prompt ? [READ_ISSUE, ""] : []),
    ...limits,
  ].join("\n");
}

/** The regenerable files — what `check` diffs and `sync` rewrites. */
function render(ctx: InitContext): Record<string, string> {
  const stages = templateFor(ctx.inputs["work_type"] ?? "", ctx.workspaceRoot);
  const dirs = stageDirs(stages);
  const r = workspaceStandards(ctx);
  const base = vars(ctx, stages);
  const files: Record<string, string> = {
    "_shared/standards.md": renderStandards(r),
    "_shared/issues-report.md": buildIssuesReportMd(
      ctx.workspaceName,
      issueIdOfMeta(ctx.meta),
      issueTrackerOrNull({ project: ctx.inputs["project"], text: issueIdOfMeta(ctx.meta) }),
      base.questionTool,
    ),
  };
  files["_shared/pr-rules.md"] = buildPrRulesMd(`stages/${prDir(stages)}/output/`, base.autonomous);
  const blocks = workspaceStageText(
    ctx.repos.map(([name]) => name),
    list(ctx.meta["SERVICES"]),
    ctx.workspaceRoot,
  );
  stages.forEach((stage, i) => {
    files[`stages/${dirs[i]}/CONTEXT.md`] = renderContract(
      dirs[i],
      stage,
      { ...base, standards: standardsRef(stage.standards, r) },
      i === 0 ? firstStep(Boolean(issueIdOfMeta(ctx.meta))) : "",
      (stage.roles ?? [])
        .map((role) => blocks[role])
        .filter(Boolean)
        .join("\n\n"),
      BUILD_STAGES.includes(stages[i + 1]?.name ?? ""),
    );
  });
  return files;
}

/** Rebuild what `render` needs from the workspace on disk, for check/sync. */
function contextFromDisk(root: string, quiet = false): InitContext {
  const cfg = loadConfigFile(root, null, quiet);
  const inputs: Record<string, string> = {};
  for (const [, , field] of _INPUT_FIELDS) {
    const value = cfg[field];
    if (value !== undefined && value !== null) {
      inputs[field] = Array.isArray(value) ? value.map(String).join(",") : String(value);
    }
  }
  return {
    workspaceRoot: root,
    workspaceName: path.basename(root),
    repos: repoDirs(root).map((d): [string, string] => [path.basename(d), ""]),
    task: inputs["task"] ?? "",
    meta: { FEATURE: inputs["feature"] ?? "", SERVICES: inputs["services"] ?? "" },
    inputs,
    configOverride: null,
  };
}

// SW-1457: the skills the contracts invoke (ponytail row, implement and review steps). jit's phase
// skills route work to .werkmeister/notes/, which an icm run does not use, so they stay out.
const ICM_SKILLS = ["w9r-ponytail", "w9r-ponytail-review"];

/**
 * The projected skill files, keyed by path from the workspace root, and the skills whose
 * source has no SKILL.md: reported, never skipped in silence (SW-1457).
 */
function skillFiles(root: string): { files: Record<string, string>; missing: string[] } {
  const dir = harnessLayoutFor(root).skillsDir;
  const files: Record<string, string> = {};
  const missing: string[] = [];
  for (const name of ICM_SKILLS) {
    const src = path.join(skillsSourceDir(), name);
    if (!fs.existsSync(path.join(src, "SKILL.md"))) {
      missing.push(name);
      continue;
    }
    // A vendored skill's LICENSE travels with every copy (MIT).
    for (const file of ["SKILL.md", "LICENSE"])
      if (fs.existsSync(path.join(src, file)))
        files[`${dir}/${name}/${file}`] = fs.readFileSync(path.join(src, file), "utf8");
  }
  return { files, missing };
}

/** The check entry for a skill whose source is gone: sync cannot write it. */
const missingSource = (name: string) =>
  `missing skill source: ${path.join(skillsSourceDir(), name, "SKILL.md")}`;

function differs(root: string, rel: string, body: string): boolean {
  try {
    return fs.readFileSync(path.join(root, rel), "utf8") !== body;
  } catch {
    return true;
  }
}

function writeRel(root: string, rel: string, body: string): void {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
}

/**
 * What check reports and sync fixes: the drifted files, and the external workflow folder
 * edited or replaced since the lock was written (SW-1078). No lock, as before SW-1078, is no change.
 */
function stale(root: string): {
  drift: Array<[string, string]>;
  /** Skill files kept apart from the contracts: restoring one re-renders nothing, so it never moves the lock. */
  skills: Array<[string, string]>;
  missing: string[];
  /** What the gate manifest should hold; apart from the contracts, like the skills. */
  manifest: string | null;
  changed: string | null;
  ext: string | null;
  foreign: boolean;
} {
  const ctx = contextFromDisk(root);
  const wt = (ctx.inputs["work_type"] ?? "").trim().toLowerCase();
  const lock = readWorkflowLock(root);
  // Skills render the same whatever the stages are, so foreign stages still get them back.
  const { files, missing } = skillFiles(root);
  const skills = Object.entries(files).filter(([rel, body]) => differs(root, rel, body));
  const manifest = manifestBody(ctx);
  // SW-1287: a removed non-built-in folder falls back to feature, so its own stages read as foreign; still name it.
  if (foreignStageDirs(root, templateFor(wt, root)).length)
    return {
      drift: [],
      skills,
      missing,
      manifest,
      changed: lock && !fs.existsSync(lock.source) ? lock.source : null,
      ext: null,
      foreign: true,
    };
  const ext = findWorkflow(root, wt);
  // A removed folder (now the built-in) is named by the lock: there is no current one to name.
  const changed = !lock
    ? null
    : !ext
      ? lock.source
      : ext !== lock.source || workflowLock(ext).hash !== lock.hash
        ? ext
        : null;
  const drift = Object.entries(render(ctx)).filter(([rel, body]) => differs(root, rel, body));
  return { drift, skills, missing, manifest, changed, ext, foreign: false };
}

function init(ctx: InitContext): void {
  const root = ctx.workspaceRoot;
  const stages = templateFor(ctx.inputs["work_type"] ?? "", ctx.workspaceRoot);
  // templateFor falls back to feature silently; a typo (`bug`) would get the wrong stages unnoticed (SW-874).
  const wt = (ctx.inputs["work_type"] ?? "").trim().toLowerCase();
  const [ext, ...shadowed] = workflowCandidates(root, wt);
  if (ext) {
    const shared = sharedRoots().map((r) => path.join(r, wt));
    const replaces = Object.hasOwn(ICM_TEMPLATES, wt) ? ` (replaces the built-in ${wt})` : "";
    const overridden = shadowed.filter((d) => shared.includes(d));
    info(
      `work_type "${wt}": workflow from ${ext}${replaces}${overridden.length ? `; shadows ${overridden.join(" and ")}` : ""}.`,
    );
    for (const dir of shadowed.filter((d) => !shared.includes(d)))
      warn(`work_type "${wt}": ${dir} is shadowed by ${ext} (repos are searched in name order).`);
  } else if (wt && !Object.hasOwn(ICM_TEMPLATES, wt))
    warn(
      `work_type "${ctx.inputs["work_type"]}" is not a template; using feature. Valid: ${Object.keys(ICM_TEMPLATES).join(", ")}.`,
    );
  const foreign = foreignStageDirs(root, stages);
  if (foreign.length) {
    warn(
      `stages/ holds ${foreign.join(", ")}, which the current ${ctx.inputs["work_type"] || "feature"} template does not render — ` +
        "left AGENTS.md, CLAUDE.md, CONTEXT.md, _shared/ and stages/ as they are so the run keeps its pipeline. " +
        "To regenerate them from the current template, move stages/ aside and rerun.",
    );
  }
  const layout = harnessLayoutFor(root);
  const files: Record<string, string> = foreign.length
    ? {}
    : {
        [layout.instructionsFile]: renderClaudeMd(ctx, stages) + layout.notice(),
        ...(layout.importStub && { [layout.importStub]: `@${layout.instructionsFile}\n` }),
        "CONTEXT.md": renderPipeline(ctx, stages),
        ...render(ctx),
      };
  // The brief is the operator's once written — same rule as seedStartingHandoff —
  // except an untouched placeholder, rebuilt once there is an issue copy to brief from.
  const briefPath = path.join(root, "BRIEF.md");
  const existing = fs.existsSync(briefPath) ? fs.readFileSync(briefPath, "utf8") : null;
  if (existing === null || (ctx.issue?.fetchedAt && PLACEHOLDER_BRIEF_RE.test(existing))) {
    files["BRIEF.md"] = renderBrief(ctx);
  }
  // Skills too when stages are foreign: the contracts on disk still invoke them.
  const skills = skillFiles(root);
  for (const name of skills.missing) warn(`${missingSource(name)} — the stage contracts invoke it`);
  for (const [rel, body] of Object.entries({ ...files, ...skills.files })) {
    writeRel(root, rel, body);
    success(`Wrote ${rel}`);
  }
  // Never write into an existing output/: it holds a run in progress.
  for (const dir of foreign.length ? [] : stageDirs(stages)) {
    const out = path.join(root, "stages", dir, "output");
    if (!fs.existsSync(out)) {
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, ".gitkeep"), "");
    }
  }
  // Pins the external workflow the contracts came from, so skills check can name an edit to it (SW-1078).
  if (!foreign.length) {
    writeWorkflowLock(root, ext ? workflowLock(ext) : null);
    if (ext) success(`Wrote ${WORKFLOW_LOCK}`);
  }
  // The gate manifest and hooks. After a switch from jit, with or without
  // --prune-context, this also replaces jit's: its SessionStart's `skills check ||
  // skills sync` would hit icm's own sync and overwrite hand-edited stage
  // contracts. refresh() is idempotent and silent on a clean workspace.
  icm.refresh(root);
}

const STANDARDS_REF = "- Reference (every run): `../../_shared/standards.md` — rows ";
const GATE_ROW =
  /^`stages\/[^/]+\/output\/(.+)` reads `status: decided` — the flip \*is\* the approval, do not ask again$/;
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * SW-1079: write the workspace's rendered stages back out as an external workflow folder
 * (`workflow.yaml` + `stages/<name>.md`) that `loadWorkflow` renders into the same contracts.
 * Strips what renderContract adds and turns `vars()` values back into `{{at:…}}`, `{{repos}}`, `{{restart}}`.
 */
export function exportWorkflow(
  root: string,
  outDir: string,
): { stages: string[]; warnings: string[] } {
  const stagesRoot = path.join(root, "stages");
  const dirs = fs.existsSync(stagesRoot)
    ? fs
        .readdirSync(stagesRoot)
        .filter(
          (d) =>
            /^\d\d_[a-z0-9-]+$/.test(d) && fs.existsSync(path.join(stagesRoot, d, "CONTEXT.md")),
        )
        .sort()
    : [];
  if (String(readWorkspaceField(root, "context_strategy") ?? "").trim() !== "icm" || !dirs.length)
    throw new WorkflowError(`${root} is not an icm workspace (no stages/NN_*/CONTEXT.md)`);
  // Refuse rather than overwrite: the target may be a workflow folder someone maintains.
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length)
    throw new WorkflowError(`${outDir} exists and is not empty`);

  const v = vars(contextFromDisk(root), []);
  const names = dirs.map((d) => d.slice(3));
  // The stage before the build renders its own ask line (SW-1708).
  const asks = [askLine(v.questionTool), askLine(v.questionTool, false, true)];
  const pipeline = fs.readFileSync(path.join(root, "CONTEXT.md"), "utf8").split("\n");
  // A workspace not re-inited since SW-1231 still keeps its router in CLAUDE.md.
  const router =
    [harnessLayoutFor(root).instructionsFile, "CLAUDE.md"]
      .map((f) => path.join(root, f))
      .find((p) => fs.existsSync(p)) ?? path.join(root, harnessLayoutFor(root).instructionsFile);
  const routes = fs.readFileSync(router, "utf8").split("\n");
  const reverse = (text: string) => {
    let t = text;
    for (const [value, key] of [
      [v.restart, "{{restart}}"],
      [v.repos, "{{repos}}"],
    ])
      if (value) t = t.split(value).join(key);
    dirs.forEach((d, i) => {
      t = t.replace(
        new RegExp(`(?<![\\w./])\\.\\./${escRe(d)}(?![\\w-])`, "g"),
        `{{at:${names[i]}}}`,
      );
    });
    return t;
  };

  const workType = String(readWorkspaceField(root, "work_type") ?? "");
  // Fail closed, as stageGrants does: a template that no longer loads grants nothing.
  let template: Stage[] = [];
  try {
    template = templateFor(workType, root);
  } catch (e) {
    if (!(e instanceof WorkflowError)) throw e;
  }
  const dropped = new Set<string>();
  const lostSelfChecks: string[] = [];
  // The template's own stage paths, so its {{at:…}} renders as reverse() can read it back.
  const tv = vars(contextFromDisk(root), template);
  const stages: Record<string, unknown>[] = [];
  const files: Record<string, string> = {};
  dirs.forEach((dir, i) => {
    const t = template.find((s) => s.name === names[i]);
    const realGrants = new Set(t?.grants ?? []);
    const lines = fs.readFileSync(path.join(stagesRoot, dir, "CONTEXT.md"), "utf8").split("\n");
    const job = lines[0].slice(`# ${dir} — `.length);
    let standards: Stage["standards"] = "none";
    const grants: string[] = [];
    const out: string[] = [`# ${names[i]} — ${job}`];
    let section = "";
    let selfCheck: string[] | null = null;
    const humanCheck: string[] = [];
    let fenced = false;
    for (const line of lines.slice(1)) {
      // A `##` inside a code fence is text, as the loader reads it.
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      const h = fenced ? null : /^## (.+)$/.exec(line);
      if (h) section = h[1];
      if (section === "Pre-approved") {
        const g = /^- `werkmeister (.+?)( …)?`$/.exec(line);
        const grant = g && (g[2] ? `${g[1]}:*` : g[1]);
        // Grants come from the workspace's template; a line edited into the contract is dropped.
        if (grant && realGrants.has(grant)) grants.push(grant);
        else if (grant) dropped.add(grant);
      } else if (section === SERVICES_SECTION.slice(3)) {
        // Rendered from the registry at init, so the workflow never carries it.
      } else if (section === "Self-check") {
        if (!h) (selfCheck ??= []).push(line);
      } else if (line.startsWith(STANDARDS_REF)) {
        const rows = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]).slice(1);
        // "all" renders the active rows plus ponytail, which no list can (standardsRef).
        standards = rows.includes("ponytail") ? "all" : rows;
      } else if (line.startsWith("Do NOT load: ")) {
        out.push("## Do not load", line.slice("Do NOT load: ".length));
      } else if (
        line !== HOME_READS &&
        line !== LONG_OUTPUT &&
        line !== GROUP_READS &&
        !(section === "Process" && line.startsWith("0. ")) &&
        !(section === "Human check" && asks.includes(line))
      ) {
        if (section === "Human check" && !h) humanCheck.push(line);
        out.push(line);
      }
    }
    if (selfCheck) {
      // The handover sentence is the renderer's, not the workflow's: appended to a check without NEXT_STAGE,
      // else in its place.
      const own = t?.contract(tv).selfCheck;
      const appended = own !== undefined && !own.includes(NEXT_STAGE);
      const text = selfCheck
        .join("\n")
        .trim()
        .replace(appended ? ` ${HANDOVER_STAGE}` : HANDOVER_STAGE, appended ? "" : NEXT_STAGE);
      // An autonomous workspace never rendered its human checks; the loader needs one.
      out.push("## Human check", text, "");
      if (text !== SELF_CHECK) out.push("## Self-check", text, "");
    } else {
      // SW-1121: a non-autonomous workspace never rendered its self-checks; only the template has them.
      const c = t?.contract(tv);
      if (c?.selfCheck && humanCheck.join("\n").trim() === c.humanCheck.trim()) {
        while (out.at(-1) === "") out.pop();
        out.push("", "## Self-check", c.selfCheck);
      } else if (c?.selfCheck) lostSelfChecks.push(names[i]);
    }
    const row = pipeline.find((l) => l.startsWith(`| \`${dir}\` | ${job} | `)) ?? "";
    const cells = row.slice(`| \`${dir}\` | ${job} | `.length, -" |".length);
    const cut = cells.indexOf(" | ");
    const route = routes.find((l) => l.includes(` | \`stages/${dir}/CONTEXT.md\` | `)) ?? "";
    const enter = route.slice(2, route.indexOf(` | \`stages/${dir}/CONTEXT.md\``));
    const stage: Record<string, unknown> = {
      name: names[i],
      job,
      writes: cells.slice(0, cut),
      check: cells.slice(cut + 3),
    };
    const roles = t?.roles;
    if (roles?.length) stage.role = roles.length === 1 ? roles[0] : roles;
    const gate = GATE_ROW.exec(enter);
    if (i > 0 && gate) stages[i - 1].gate = gate[1];
    else if (
      i > 0 &&
      enter !== `\`${dirs[i - 1]}\` output ${v.autonomous ? "self-checked" : "approved"}`
    )
      stage.enter = enter;
    stage.standards = standards;
    if (grants.length) stage.grants = grants;
    stages.push(stage);
    files[`stages/${names[i]}.md`] = reverse(out.join("\n").trimEnd()) + "\n";
  });

  files["workflow.yaml"] = stringifyYaml({ version: 1, stages }, { lineWidth: 0 });
  for (const [rel, body] of Object.entries(files)) writeRel(outDir, rel, body);
  try {
    loadWorkflow(outDir, USER_GRANTS);
  } catch (e) {
    for (const rel of ["workflow.yaml", "stages"])
      fs.rmSync(path.join(outDir, rel), { recursive: true, force: true });
    throw e;
  }
  const userOnly = [
    ...new Set(stages.flatMap((s) => (s.grants as string[] | undefined) ?? [])),
  ].filter((g) => !ALLOWED_GRANTS.includes(g));
  return {
    stages: names,
    warnings: [
      ...(v.autonomous
        ? [
            "autonomous workspace: its human checks were never rendered; each stages/<name>.md uses its self-check as the human check",
          ]
        : []),
      ...lostSelfChecks.map(
        (s) =>
          `self-check not recovered for ${s}: its human check differs from the ${workType} template's, so an autonomous run gets the generic self-check; add a ## Self-check to stages/${s}.md`,
      ),
      ...(dropped.size
        ? [
            `dropped grants ${[...dropped].join(", ")}: listed under Pre-approved but not granted by those stages in this workspace's ${workType} template`,
          ]
        : []),
      ...(userOnly.length
        ? [
            `grants ${userOnly.join(", ")} load only from ~/.werkmeister/workflows/<type>/; for a repo's .werkmeister/workflows/, remove them from workflow.yaml`,
          ]
        : []),
    ],
  };
}

export const icm: ContextStrategy = {
  id: "icm",
  init,
  // `werkmeister feature up` runs this too, which is how existing workspaces get the
  // standards gate, PR guard, allow rules and model. The manifest comes first: it replaces
  // one jit left, whose `phase_gate` would deny every edit here, and opencode's plugin
  // calls the gate whatever hooks are written below.
  refresh(root) {
    const manifest = manifestBody(contextFromDisk(root, true));
    if (manifest === null && manifestStale(root, null))
      warn(
        `${standardsDirProblem() || `no active standard besides the universal ones (standards tree: ${standardsDirPath()})`} — the standards gate is off`,
      );
    writeManifest(root, manifest);
    if (!writeHarnessHooks(root)) return;
    writeIcmHooks(root);
    writeWorkspaceSettings(root);
  },
  check(root) {
    const { drift, skills, missing, manifest, changed } = stale(root);
    return [
      ...(changed ? [`${TEMPLATE_CHANGED}: ${changed}`] : []),
      ...[...drift, ...skills].map(([rel]) => rel),
      ...missing.map(missingSource),
      ...(manifestStale(root, manifest) ? [`stale: ${MANIFEST}`] : []),
    ];
  },
  sync(root) {
    const { drift, skills, manifest, changed, ext, foreign } = stale(root);
    if (foreign && changed)
      info(
        `${changed} is gone and stages/ no longer match the fallback template: restore the folder, or move stages/ aside and rerun init.`,
      );
    const wrote: string[] = [];
    for (const [rel, body] of drift) {
      writeRel(root, rel, body);
      info(`wrote ${rel}`);
      wrote.push(rel);
    }
    // Only a sync that re-renders moves the lock; a template edit that renders the same text still counts.
    const lock = ext ? workflowLock(ext) : null;
    // Foreign stages re-render nothing, so the lock stays and check keeps naming the removed folder (SW-1287).
    if (!foreign && (wrote.length || changed) && (lock || changed)) {
      writeWorkflowLock(root, lock);
      info(`${lock ? "wrote" : "removed"} ${WORKFLOW_LOCK}`);
      wrote.push(WORKFLOW_LOCK);
    }
    // Its rule 3 redirects into logs/, and a shell redirect makes no folder (SW-1091).
    if (wrote.includes("_shared/pr-rules.md")) fs.mkdirSync(logsDir(root), { recursive: true });
    for (const [rel, body] of skills) {
      writeRel(root, rel, body);
      info(`wrote ${rel}`);
      wrote.push(rel);
    }
    if (manifestStale(root, manifest)) {
      writeManifest(root, manifest);
      info(`${manifest === null ? "removed" : "wrote"} ${MANIFEST}`);
      wrote.push(MANIFEST);
    }
    return { wrote };
  },
  // Injects nothing: the route table is read by the agent itself. The hook is here for the
  // gate: compact and clear drop the delivered standards from the context, so they gate again.
  sessionContext(root, payload) {
    const source = String(payload["source"] || "");
    if (source === "compact" || source === "clear")
      resetSessionState(root, String(payload["session_id"] || ""));
    return null;
  },
  gate: gateMain,
  ownedPaths: () => [
    "CLAUDE.md",
    "AGENTS.md",
    "CONTEXT.md",
    "BRIEF.md",
    "_shared",
    "stages",
    // Exact folders, not w9r-*: jit's other skills stay leftovers that --prune-context can remove.
    ...ICM_SKILLS.flatMap((s) => [`.claude/skills/${s}`, `.agents/skills/${s}`]),
    MANIFEST,
    `${DOT_DIR}/.gate`,
  ],
  decisions: stageDecisions,
};
