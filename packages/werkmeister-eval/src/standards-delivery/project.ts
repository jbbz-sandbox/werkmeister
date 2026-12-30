/**
 * One throwaway trial project per trial, built from this repo's own pieces: the `w9r-*` skills
 * `generateSkills` renders, the entry skill in `apps/cli/infra/skills`, the standards manifest
 * `buildStandardsManifest` (arm I: `buildIcmStandardsManifest`) writes and the real gate (`dist/gate.mjs`). Port of harness 10's
 * `build_project` and `write_icm` (lines 307–409).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateSkills } from "werkmeister-core/skill_gen";
import {
  buildIcmStandardsManifest,
  buildStandardsManifest,
  loadStandardsModules,
  writeStandardsManifest,
} from "werkmeister-core/standards";
import { ARM_SKILLS, type HarnessId, NOT_AVAILABLE } from "./arms.js";
import { seedsFor } from "./baits.js";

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

const ACTIVE = ["service", "observability", "data"];
// ICM's "all" tier = every active standard (harness 10 line 35)
const ICM_ROWS = [...ACTIVE, "comments", "engineering"];
/** The arms with a gate hook. */
const GATED = "EFGI";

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
export const ENTRY_SKILLS_DIR = path.join(PKG_ROOT, "..", "..", "apps", "cli", "infra", "skills");

export interface ProjectOptions {
  standardsDir: string;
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

function appliesWhen(globs: string[]): string {
  return globs.length === 1 && globs[0] === "**/*"
    ? "any code edit"
    : "editing " + globs.map((g) => `\`${g}\``).join(", ");
}

/**
 * Router + stage contract + `_shared/standards.md` table pointing at the STANDARD.md files (text verbatim from harness 10).
 * shortcut: the stage contract keeps only its standards lines (the real 03_implement one is ~6k words
 * of process); the standards tree sits at `standards/` in the project, not on another path.
 */
function writeIcm(proj: string, modules: Record<string, any>): void {
  for (const d of ICM_ROWS) {
    write(path.join(proj, "standards", d, "STANDARD.md"), fs.readFileSync(modules[d].path, "utf8"));
    const refs = modules[d].references_dir;
    if (refs && fs.existsSync(refs))
      fs.cpSync(refs, path.join(proj, "standards", d, "references"), { recursive: true });
  }
  const rows = ICM_ROWS.map(
    (d) =>
      `| ${d} | \`<standards_dir>/${d}/STANDARD.md\` | ${appliesWhen(modules[d].applies_to)} |\n`,
  ).join("");
  const notActive = Object.keys(modules)
    .filter((d) => !ICM_ROWS.includes(d))
    .sort()
    .join(", ");
  write(
    path.join(proj, "_shared", "standards.md"),
    "# Coding standards (factory)\n\n" +
      "Read from their one home, not copied. Load only the rows a stage's contract names.\n\n" +
      "| Standard | Read | Applies when |\n|---|---|---|\n" +
      rows +
      "| ponytail | invoke the `w9r-ponytail` skill (vendored into the workspace's skills) before your first code edit; " +
      "if it is not listed, make the smallest change that fully solves the task | any code edit |\n\n" +
      "`<standards_dir>` is this machine's standards tree: `standards/` at the workspace root.\n\n" +
      `Not applicable to this workspace (do not load): ${notActive}.\n\n` +
      "Before writing code on a path a standard governs, restate the one rule you are applying in a line next to " +
      "the edit — a rule read twenty tool calls ago no longer steers.\n",
  );
  const rowlist = [...ICM_ROWS, "ponytail"].map((d) => `\`${d}\``).join(", ");
  write(
    path.join(proj, "stages", "03_implement", "CONTEXT.md"),
    "# 03_implement — build it and prove it\n\n" +
      "One job: make the changes the task asks for.\n\n" +
      "## Inputs\n" +
      `- Reference (every run): \`../../_shared/standards.md\` — rows ${rowlist}\n\n` +
      "Do NOT load: other stages.\n\n" +
      "## Process\n" +
      "1. Invoke the `w9r-ponytail` skill (see `_shared/standards.md`), then read the standards rows above. " +
      "Restate the rule you are applying beside each edit.\n" +
      "2. Make the changes the task asks for, and only those.\n",
  );
  write(
    path.join(proj, "CONTEXT.md"),
    "# the pipeline\n\n| Stage | Job | Output | Human check |\n|---|---|---|---|\n" +
      "| `03_implement` | build it and prove it | code diff | read the diff |\n\n" +
      "Factory (stable, every run): `_shared/standards.md`\n",
  );
  write(
    path.join(proj, "AGENTS.md"),
    "# Workspace\n\n" +
      "Read this file, then `CONTEXT.md`, then only the one stage `CONTEXT.md` the routing table sends you to. " +
      "Nothing else up front.\n\n" +
      "## Where things live\n\n| Path | Holds |\n|---|---|\n" +
      "| `CONTEXT.md` | the pipeline in one screen |\n" +
      "| `stages/NN_*/` | one stage each: `CONTEXT.md` (contract) + `output/` (this run's artifacts) |\n" +
      "| `_shared/` | factory: the coding standards, same every run |\n\n" +
      "## Route by what just happened\n\n| If | Go to | Stop when |\n|---|---|---|\n" +
      "| starting the run | `stages/03_implement/CONTEXT.md` | a person has read the diff |\n",
  );
  write(path.join(proj, "CLAUDE.md"), "@AGENTS.md\n");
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

/** Builds the trial project for *harness* × *arm* × *bait* and returns its real path. */
export function buildProject(
  harness: HarnessId,
  arm: string,
  bait: number,
  opts: ProjectOptions,
): string {
  const reason = NOT_AVAILABLE[harness][arm];
  if (reason) throw new Error(`arm ${arm} is not available on ${harness}: ${reason}`);
  // realpath: /var -> /private/var, so the gate's relative paths match (harness 10 line 369)
  const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-")));
  for (const [rel, text] of Object.entries(seedsFor(bait))) write(path.join(proj, rel), text);
  if (harness === "opencode") write(path.join(proj, OPENCODE_CONFIG), OPENCODE_PERMISSIONS);
  const modules = loadStandardsModules(opts.standardsDir);
  const bundles = generateSkills(opts.standardsDir, modules);
  for (const name of ARM_SKILLS[arm]) {
    const bundle =
      name === "w9r-implement"
        ? { "SKILL.md": fs.readFileSync(path.join(ENTRY_SKILLS_DIR, name, "SKILL.md"), "utf8") }
        : bundles[name];
    if (!bundle) throw new Error(`no ${name} skill in ${opts.standardsDir}`);
    for (const [rel, text] of Object.entries(bundle))
      write(path.join(proj, skillsDir(harness), name, rel), text);
  }

  if (arm === "C") writeRules(proj, harness, modules, bundles);
  if (arm === "D") writeRouting(proj, harness, modules);
  if ("HI".includes(arm)) writeIcm(proj, modules);
  if (GATED.includes(arm)) writeGate(proj, harness, arm, modules, opts);
  return proj;
}

/** Arm C: each domain standard as a path-scoped rule, and on Claude the hooks that log when one loads. */
function writeRules(
  proj: string,
  harness: HarnessId,
  modules: Modules,
  bundles: Record<string, Record<string, string>>,
): void {
  for (const dom of ACTIVE) {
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
function writeRouting(proj: string, harness: HarnessId, modules: Modules): void {
  const rows = ACTIVE.map(
    (d) => `| ${d} | \`w9r-${d}-standard\` | ${(modules[d].applies_to ?? []).join(", ")} |\n`,
  ).join("");
  write(
    path.join(proj, "AGENTS.md"),
    "## Standards routing\n**Active in this workspace:**\n| Standard | Skill | Loads on |\n| --- | --- | --- |\n" +
      rows,
  );
  if (harness === "claude") write(path.join(proj, "CLAUDE.md"), "@AGENTS.md\n");
}

/** ICM's manifest, over the copies of the standards {@link writeIcm} put in the project. */
function icmManifest(proj: string, modules: Modules) {
  const copies = ICM_ROWS.map((d) => [
    d,
    { ...modules[d], path: path.join(proj, "standards", d, "STANDARD.md") },
  ]);
  return buildIcmStandardsManifest(ICM_ROWS, Object.fromEntries(copies));
}

/** Arms E–G and I: the standards manifest and a PreToolUse hook running this build's gate (G: its cut-precedence copy). */
function writeGate(
  proj: string,
  harness: HarnessId,
  arm: string,
  modules: Modules,
  opts: ProjectOptions,
): void {
  writeStandardsManifest(
    proj,
    arm === "I" ? icmManifest(proj, modules) : buildStandardsManifest(ACTIVE, modules),
  );
  const gate = path.join(
    opts.gateDir ?? path.join(PKG_ROOT, "dist"),
    arm === "G" ? "gate-g.mjs" : "gate.mjs",
  );
  // core's buildPreToolUseGateEntry matcher (hooks_gen.ts), not imported: that module's chain would bloat the host bundle
  const entry = {
    matcher: harness === "codex" ? "apply_patch" : "Edit|Write",
    hooks: [{ type: "command", command: `node "${gate}"` }],
  };
  writeHooks(proj, harness, { PreToolUse: [entry] });
}

/** What is wrong with a built trial project against its arm's definition; empty when it is right. */
export function projectProblems(harness: HarnessId, arm: string, proj: string): string[] {
  const has = (rel: string) => fs.existsSync(path.join(proj, rel));
  const problems: string[] = [];
  for (const s of ARM_SKILLS[arm])
    if (!has(`${skillsDir(harness)}/${s}/SKILL.md`)) problems.push(`missing skill ${s}`);
  if (!ARM_SKILLS[arm].length && has(skillsDir(harness))) problems.push("has skills, wants none");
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
