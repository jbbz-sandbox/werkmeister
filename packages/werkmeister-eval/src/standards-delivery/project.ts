/**
 * One throwaway trial project per trial, built from this repo's own pieces: the `w9r-*` skills
 * `generateSkills` renders, the entry skill in `apps/cli/infra/skills`, the standards manifest
 * `buildStandardsManifest` writes, the ICM files its strategy generates (arm J) and the real gate
 * (`dist/gate.mjs`). Port of harness 10's `build_project` (lines 307–409).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateSkills } from "werkmeister-core/skill_gen";
import {
  buildStandardsManifest,
  loadStandardsModules,
  writeStandardsManifest,
} from "werkmeister-core/standards";
import { strategyById } from "werkmeister-core/strategies";
import { armSkills, BASE_ACTIVE, GRID_ACTIVE, type HarnessId, NOT_AVAILABLE } from "./arms.js";
import type { EvalCase, Kind } from "./tasks.js";

type Modules = ReturnType<typeof loadStandardsModules>;

/**
 * Every OpenCode trial, arm A included: no shell, nothing outside the project (opencode.ai/docs/permissions:
 * the last matching rule wins). A safety fence, not a way of delivering a standard.
 */
export const OPENCODE_CONFIG = ".opencode/opencode.json";
const OPENCODE_PERMISSIONS = JSON.stringify(
  {
    permissions: [
      { action: "shell", resource: "*", effect: "deny" },
      { action: "external_directory", resource: "*", effect: "deny" },
    ],
  },
  null,
  2,
);

/** The arms with a gate hook. */
const GATED = "EFGJ";

/** The nearest folder above this module that holds *rel*. */
function findUp(rel: string): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!fs.existsSync(path.join(dir, rel))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`no ${rel} above ${fileURLToPath(import.meta.url)}`);
    dir = parent;
  }
  return dir;
}

/** packages/werkmeister-eval, from src/, dist/ or the bundle alike. */
export const PKG_ROOT = findUp("standards-delivery/render-tables.mjs");
const CLI_ROOT = path.join(PKG_ROOT, "..", "..", "apps", "cli");
export const ENTRY_SKILLS_DIR = path.join(CLI_ROOT, "infra", "skills");

export interface ProjectOptions {
  standardsDir: string;
  /** The domain standards in force, besides comments and engineering. */
  active: string[];
  /** Folder holding gate.mjs and gate-g.mjs; default the package's dist/. */
  gateDir?: string;
}

const write = (p: string, text: string) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
};

const skillsDir = (harness: HarnessId) =>
  harness === "claude" ? ".claude/skills" : ".agents/skills";
const HOOK_FILE: Record<HarnessId, string> = {
  claude: ".claude/settings.json",
  codex: ".codex/hooks.json",
  grok: ".cursor/hooks.json",
  opencode: "",
};

/** The standards tree's commit, or "unknown" outside git. */
export function standardsCommit(standardsDir: string): string {
  try {
    return execFileSync("git", ["-C", standardsDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  } catch {
    return "unknown";
  }
}

/** The tree's standards in *to*, without their `eval/` folders: those hold the answers. */
function copyStandards(standardsDir: string, modules: Modules, to: string): void {
  for (const { path: file } of Object.values(modules)) {
    const from = String(file);
    if (path.basename(from) !== "STANDARD.md") {
      write(path.join(to, path.basename(from)), fs.readFileSync(from, "utf8"));
      continue;
    }
    const dir = path.dirname(from);
    fs.cpSync(dir, path.join(to, path.relative(standardsDir, dir)), {
      recursive: true,
      filter: (p) => p !== path.join(dir, "eval"),
    });
  }
}

/** Runs *fn* with *vars* in the environment, and puts back what was there. */
function withEnv<T>(vars: Record<string, string>, fn: () => T): T {
  const before = Object.keys(vars).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const [k, v] of before) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const TREE_SENTENCE = /^`<standards_dir>` is this machine's standards tree: .*$/m;

/**
 * Arm J: the files `werkmeister workspace init` writes for an ICM workspace, from its own generator, at
 * the implement stage. Changed only where a trial can't do what a workspace can, since the CLI is fenced
 * off: the standards are a copy in the project, their path is written out, and the harness's own config
 * goes (its hooks, permissions and MCP server all lead to the real CLI; {@link writeGate} adds the gate).
 */
function writeGeneratedIcm(
  proj: string,
  harness: HarnessId,
  task: string,
  modules: Modules,
  opts: ProjectOptions,
): void {
  const standards = path.join(proj, "standards");
  copyStandards(opts.standardsDir, modules, standards);
  write(
    path.join(proj, ".werkmeister", "workspace.yml"),
    "feature: trial\ncontext_strategy: icm\nwork_type: feature\n" +
      // Grok Build reads the layout werkmeister calls `cursor`.
      `harness: ${harness === "grok" ? "cursor" : harness}\n` +
      `standards_override:\n  add: ${JSON.stringify([...opts.active, ...BASE_ACTIVE])}\n`,
  );
  // A home of its own, so nothing on this machine (its registry, its own workflows) shapes a trial.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-home-"));
  try {
    const config = path.join(home, "config.yaml");
    const services = path.join(home, "services.yaml");
    write(services, "services: {}\n");
    write(
      config,
      `version: 1\noverrides:\n  standards_dir: ${JSON.stringify(standards)}\n  services_yaml: ${JSON.stringify(services)}\n`,
    );
    withEnv({ WERKMEISTER_CONFIG_FILE: config, WERKMEISTER_ROOT: CLI_ROOT }, () =>
      strategyById("icm").init({
        workspaceRoot: proj,
        workspaceName: "trial",
        repos: [],
        task,
        meta: { FEATURE: "trial" },
        inputs: { work_type: "feature", starting_prompt: task },
        configOverride: null,
      }),
    );
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }

  const shared = path.join(proj, "_shared", "standards.md");
  const text = fs.readFileSync(shared, "utf8");
  if (!TREE_SENTENCE.test(text))
    throw new Error("the ICM generator's sentence on <standards_dir> has changed: update arm J");
  write(
    shared,
    text.replace(
      TREE_SENTENCE,
      "`<standards_dir>` is this machine's standards tree: `standards/` at the workspace root.",
    ),
  );
  write(
    path.join(proj, "stages", "02_spec", "output", "spec.md"),
    `status: decided\n\n# Spec\n\n${task}\n`,
  );
  const configs = [
    ".claude/settings.json",
    ".codex",
    ".cursor",
    ".werkmeister/claude-permissions.json",
  ];
  for (const config of configs)
    fs.rmSync(path.join(proj, config), { recursive: true, force: true });
}

// Arm C on Claude: one JSON line per hook event, for InstructionsLoaded's timing against the first edit.
const LOG_CMD =
  "node -e \"let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify(JSON.parse(s))))\" " +
  '>> "$CLAUDE_PROJECT_DIR/.exp/events.jsonl"';

/** The hook file each harness reads, holding *entry* under PreToolUse. */
function writeHooks(proj: string, harness: HarnessId, hooks: Record<string, unknown[]>): void {
  if (harness === "claude")
    write(path.join(proj, ".claude", "settings.json"), JSON.stringify({ hooks }, null, 2));
  else if (harness === "codex")
    write(path.join(proj, ".codex", "hooks.json"), JSON.stringify({ hooks }, null, 2));
  // Grok runs a .cursor/hooks.json only with a positive integer version (hooks_gen.ts).
  else
    write(path.join(proj, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks }, null, 2));
}

/** Builds the trial project for *harness* × *arm* × *c* in its *kind* wording and returns its real path. */
export function buildProject(
  harness: HarnessId,
  arm: string,
  c: EvalCase,
  kind: Kind,
  opts: ProjectOptions,
): string {
  if (arm === "H" || arm === "I")
    throw new Error(`arm ${arm} no longer runs: its hand-written ICM contract is gone, use arm J`);
  const reason = NOT_AVAILABLE[harness][arm];
  if (reason) throw new Error(`arm ${arm} is not available on ${harness}: ${reason}`);
  // realpath: /var -> /private/var, so the gate's relative paths match (harness 10 line 369)
  const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-")));
  try {
    for (const [rel, text] of Object.entries(c.seed)) write(path.join(proj, rel), text);
    if (harness === "opencode") write(path.join(proj, OPENCODE_CONFIG), OPENCODE_PERMISSIONS);
    const modules = loadStandardsModules(opts.standardsDir);
    const bundles = generateSkills(opts.standardsDir, modules);
    for (const name of armSkills(arm, opts.active)) {
      const bundle =
        name === "w9r-implement"
          ? { "SKILL.md": fs.readFileSync(path.join(ENTRY_SKILLS_DIR, name, "SKILL.md"), "utf8") }
          : bundles[name];
      if (!bundle) throw new Error(`no ${name} skill in ${opts.standardsDir}`);
      for (const [rel, text] of Object.entries(bundle))
        write(path.join(proj, skillsDir(harness), name, rel), text);
    }

    if (arm === "C") writeRules(proj, harness, modules, bundles, opts.active);
    if (arm === "D") writeRouting(proj, harness, modules, opts.active);
    if (arm === "J") writeGeneratedIcm(proj, harness, c.task[kind] ?? "", modules, opts);
    if (GATED.includes(arm)) writeGate(proj, harness, arm, modules, opts);
    return proj;
  } catch (e) {
    fs.rmSync(proj, { recursive: true, force: true });
    throw e;
  }
}

/** Arm C: each domain standard as a path-scoped rule, and on Claude the hooks that log when one loads. */
function writeRules(
  proj: string,
  harness: HarnessId,
  modules: Modules,
  bundles: Record<string, Record<string, string>>,
  active: string[],
): void {
  for (const dom of active) {
    let body = bundles[`w9r-${dom}-standard`]["SKILL.md"];
    body = body.slice(body.indexOf("\n---", 4) + 4).replace(/^\n+/, "");
    const globs = modules[dom].applies_to ?? [];
    if (harness === "claude")
      write(
        path.join(proj, ".claude", "rules", `${dom}.md`),
        `---\npaths:\n${globs.map((g) => `  - "${g}"\n`).join("")}---\n${body}`,
      );
    else
      write(
        path.join(proj, ".cursor", "rules", `${dom}.mdc`),
        `---\nglobs: ${globs.join(",")}\nalwaysApply: false\n---\n${body}`,
      );
  }
  if (harness !== "claude") return;
  fs.mkdirSync(path.join(proj, ".exp"));
  const log = { hooks: [{ type: "command", command: LOG_CMD }] };
  writeHooks(proj, harness, {
    InstructionsLoaded: [log],
    PreToolUse: [{ matcher: "Edit|Write", ...log }],
  });
}

/** Arm D: the routing table in AGENTS.md (CLAUDE.md imports it on Claude). */
function writeRouting(proj: string, harness: HarnessId, modules: Modules, active: string[]): void {
  const rows = active
    .map((d) => `| ${d} | \`w9r-${d}-standard\` | ${(modules[d].applies_to ?? []).join(", ")} |\n`)
    .join("");
  write(
    path.join(proj, "AGENTS.md"),
    "## Standards routing\n**Active in this workspace:**\n| Standard | Skill | Loads on |\n| --- | --- | --- |\n" +
      rows,
  );
  if (harness === "claude") write(path.join(proj, "CLAUDE.md"), "@AGENTS.md\n");
}

/**
 * Arms E–G and J: a PreToolUse hook running this build's gate (G: its cut-precedence copy), over the
 * standards manifest. Arm J's generator has already written its own.
 */
function writeGate(
  proj: string,
  harness: HarnessId,
  arm: string,
  modules: Modules,
  opts: ProjectOptions,
): void {
  if (arm !== "J") writeStandardsManifest(proj, buildStandardsManifest(opts.active, modules));
  const gate = path.join(
    opts.gateDir ?? path.join(PKG_ROOT, "dist"),
    arm === "G" ? "gate-g.mjs" : "gate.mjs",
  );
  // core's buildPreToolUseGateEntry matcher (hooks_gen.ts); test/project.test.mjs holds the two together
  const entry = {
    matcher: harness === "codex" ? "apply_patch" : "Edit|Write",
    hooks: [{ type: "command", command: `node "${gate}"` }],
  };
  writeHooks(proj, harness, { PreToolUse: [entry] });
}

/** What is wrong with a built trial project against its arm's definition; empty when it is right. */
export function projectProblems(
  harness: HarnessId,
  arm: string,
  proj: string,
  active = GRID_ACTIVE,
): string[] {
  const has = (rel: string) => fs.existsSync(path.join(proj, rel));
  const problems: string[] = [];
  const skills = arm === "J" ? ["w9r-ponytail"] : armSkills(arm, active);
  for (const s of skills)
    if (!has(`${skillsDir(harness)}/${s}/SKILL.md`)) problems.push(`missing skill ${s}`);
  if (!skills.length && has(skillsDir(harness))) problems.push("has skills, wants none");
  if (arm === "J" && !has("stages/03_implement/CONTEXT.md")) problems.push("no stage contract");
  const gate = GATED.includes(arm);
  if (gate !== has(".werkmeister/standards.json"))
    problems.push(gate ? "no standards manifest" : "has a standards manifest");
  if (gate) {
    const hooks = has(HOOK_FILE[harness])
      ? fs.readFileSync(path.join(proj, HOOK_FILE[harness]), "utf8")
      : "";
    if (!hooks.includes(arm === "G" ? "gate-g.mjs" : 'gate.mjs\\"'))
      problems.push("hook does not run the gate");
  }
  const fence = harness === "opencode" ? ".opencode" : null;
  if (arm === "A" && fs.readdirSync(proj).some((f) => f.startsWith(".") && f !== fence))
    problems.push("control arm has config files");
  if (fence && !has(OPENCODE_CONFIG)) problems.push("no OpenCode permissions fence");
  return problems;
}
