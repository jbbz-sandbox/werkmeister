/**
 * werkmeister machine config [--write] [--repos-root PATH] [--workspaces-root PATH] [--show] [--check]
 *
 * Set up and maintain the machine-global werkmeister configuration
 * (``~/.werkmeister/config.yaml`` — the single source of truth). On write it also
 * regenerates ``~/.werkmeister/env.sh``, installs a managed source-block in
 * ``~/.zshenv``, and strips the now-redundant ``env`` block from the werkmeister MCP
 * server in ``claude_desktop_config.json`` (the ``werkmeister`` wrapper self-loads
 * env.sh).
 *
 *   werkmeister machine config                       # print resolved config + origins + the whole YAML, secrets masked (read-only)
 *   werkmeister machine config --write               # interactive wizard (create or edit), then write
 *   werkmeister machine config --repos-root … …      # non-interactive set
 *   werkmeister machine config --check               # validate, incl. the workspace repo and its clone, and each Jira project's statuses and board column; nonzero exit on drift
 *
 * Values come only from the YAML at runtime; ``WERKMEISTER_*`` env vars are a derived
 * export for backward compatibility. On first run the wizard seeds its defaults
 * from any currently-exported ``WERKMEISTER_*`` so an existing machine migrates by
 * pressing Enter through.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { getReposRoot, sharedProxySkipReason } from "werkmeister-core/config";
import type { PromptSpec } from "werkmeister-core/global_config";
import * as gc from "werkmeister-core/global_config";
import { currentLogger } from "werkmeister-core/logger";
import { workspaceRepoProblems } from "werkmeister-core/machine_setup";
import { PROJECTS_UP_TO_DATE, projectsStep } from "werkmeister-core/migrate";
import { modelTiers } from "werkmeister-core/model_tiers";
import { loadProjects } from "werkmeister-core/projects";
import { sessionsLimit } from "werkmeister-core/scheduler_state";
import { workflowProblems } from "werkmeister-core/workflow_check";
import { Colors, getSandboxRoot, info, success, warn } from "../lib/config.js";
import { runWizard } from "../lib/wizard.js";

function show(cfg: ReturnType<typeof gc.load>): void {
  const paths = cfg.paths || {};
  console.log(`${Colors.BOLD}config file:${Colors.RESET} ${gc.configPath()}`);
  console.log(`${Colors.BOLD}env.sh:${Colors.RESET}      ${gc.envShPath()}`);
  console.log(
    `${Colors.BOLD}werkmeister_root:${Colors.RESET}    ${getSandboxRoot()}  ${Colors.DIM}(self-derived)${Colors.RESET}`,
  );
  for (const key of ["repos_root", "workspaces_root"]) {
    const value = paths[key];
    const origin = value ? "YAML" : "default";
    // The built-in, not the wizard's default: env is a migration seed for the
    // prompts, never read at runtime, so showing it here would name a value no
    // command would actually use.
    console.log(
      `${Colors.BOLD}${key}:${Colors.RESET}      ${value || gc.builtinPathDefault(key)}  ${Colors.DIM}(${origin})${Colors.RESET}`,
    );
  }
  // Ingress is owned by `werkmeister machine setup`, but shown here because `--show` is
  // meant to be the one place you can see the whole resolved config.
  const ingress = gc.loadIngress(cfg);
  console.log(`${Colors.BOLD}ingress:${Colors.RESET}`);
  for (const [k, v] of Object.entries(ingress)) {
    const origin = cfg.ingress?.[k] ? "YAML" : "default";
    console.log(`  ${k}: ${v}  ${Colors.DIM}(${origin})${Colors.RESET}`);
  }
  const sessions = sessionsLimit(cfg);
  // A value that can't be used reads as the default, so say default for it too.
  const set = (cfg.budget as Record<string, unknown> | undefined)?.sessions;
  const origin = Number(set ?? Number.NaN) === sessions ? "YAML" : "default";
  console.log(
    `${Colors.BOLD}budget.sessions:${Colors.RESET} ${sessions}  ${Colors.DIM}(${origin})${Colors.RESET}`,
  );

  try {
    const tiers = modelTiers(cfg);
    const tag = (o: string) => (o === "YAML" ? ` ${Colors.DIM}(YAML)${Colors.RESET}` : "");
    console.log(
      `${Colors.BOLD}models:${Colors.RESET}  default tier: ${tiers.defaultTier}${tag(tiers.defaultOrigin)}`,
    );
    for (const [harness, map] of Object.entries(tiers.byHarness)) {
      const set = Object.entries(map).filter(([, e]) => e);
      console.log(
        set.length
          ? `  ${harness}: ${set.map(([t, e]) => `${t}=${e?.model}${tag(e?.origin ?? "")}`).join(" ")}`
          : `  ${harness}: ${Colors.DIM}(none: set models.${harness}.<tier>)${Colors.RESET}`,
      );
    }
  } catch (e) {
    currentLogger().error({ err: e }, "config: model tiers failed");
    console.log(`${Colors.RED}models: ${(e as Error).message}${Colors.RESET}`);
  }

  const overrides = Object.fromEntries(Object.entries(cfg.overrides || {}).filter(([, v]) => v));
  if (Object.keys(overrides).length) {
    console.log(`${Colors.BOLD}overrides:${Colors.RESET}`);
    for (const [k, v] of Object.entries(overrides)) {
      console.log(`  ${k}: ${v}`);
    }
  }

  // Agents are pointed here instead of the raw file, so this must never print a secret (SW-268).
  if (Object.keys(cfg).length) {
    console.log(`${Colors.BOLD}config (secrets masked):${Colors.RESET}`);
    console.log(gc.redactedYaml(cfg).trimEnd());
  }
}

/** What `--check` fails on; `project add` prints it after a write too (SW-924). */
export async function configProblems(cfg: ReturnType<typeof gc.load>): Promise<string[]> {
  const problems = gc.check(cfg);
  const projects = projectsStep(true);
  // A note for the person (tokens that differ) shows, but only something --write writes fails the check.
  if (!projects.ok) problems.push(`${projects.label}: ${projects.detail}`);
  else if (projects.changed)
    problems.push(
      `${projects.label}: ${projects.detail} — run \`werkmeister machine config --write\``,
    );
  else if (projects.detail !== PROJECTS_UP_TO_DATE) warn(`${projects.label}: ${projects.detail}`);
  const repo = gc.loadWorkspaceRepo(cfg);
  if (repo) problems.push(...workspaceRepoProblems(getReposRoot(), repo));
  // SW-926: a status or column Jira lacks fails; a check that could not run (no token, Jira down) only warns.
  for (const p of loadProjects(cfg)) {
    const wf = await workflowProblems(p);
    problems.push(...wf.problems);
    for (const note of wf.notes) warn(note);
  }
  return problems;
}

export async function run(args: Record<string, unknown>): Promise<void> {
  let cfg = gc.load();

  if (args.check) {
    const problems = await configProblems(cfg);
    if (problems.length) {
      for (const p of problems) {
        console.log(`${Colors.RED}✗ ${p}${Colors.RESET}`);
      }
      // SW-162: only some problems are --write's to fix; each line above names its own fix.
      warn(
        problems.some((p) => p.includes("config --write"))
          ? "Global config out of date — run `werkmeister machine config --write` to converge."
          : "Global config has problems `--write` does not fix — see each one above.",
      );
      process.exit(1);
    }
    success("Global werkmeister config is in order.");
    return;
  }

  // SW-136: the bare form is read-only; writing the machine files takes --write
  // or a value to set. --show stays as an alias for scripts that pass it.
  if (args.show || !(args.write || args.repos_root || args.workspaces_root)) {
    show(cfg);
    return;
  }

  // The old machine tracker becomes projects before the YAML is rebuilt from cfg.
  const projects = projectsStep(false);
  if (projects.detail !== PROJECTS_UP_TO_DATE) {
    // A failure is a ✗ line, as --check prints it (error() would log to a home that may not be ours yet).
    if (projects.ok) info(`${projects.label}: ${projects.detail}`);
    else console.log(`${Colors.RED}✗ ${projects.label}: ${projects.detail}${Colors.RESET}`);
    cfg = gc.load();
  }

  // Collect values: CLI flags first, then wizard/defaults for the rest.
  const resolved: Record<string, string> = {};
  if (args.repos_root) {
    resolved.repos_root = args.repos_root as string;
  }
  if (args.workspaces_root) {
    resolved.workspaces_root = args.workspaces_root as string;
  }

  // `resolved` is read back as it fills, so a later prompt's default follows
  // the answers already given.
  const defaultFor = (spec: PromptSpec): string => gc.pathDefault(spec.key, cfg, resolved);

  const missing = gc._CONFIG_PROMPTS.filter((s) => !(s.key in resolved));
  if (missing.length) {
    if (process.stdin.isTTY) {
      await runWizard(gc._CONFIG_PROMPTS, resolved, defaultFor, {
        intro: "Global werkmeister config. Esc goes back, Ctrl-C aborts. Defaults in [brackets].",
      });
    } else {
      // Non-interactive with gaps: fall back to YAML/env/default silently.
      for (const spec of missing) {
        if (!(spec.key in resolved)) {
          resolved[spec.key] = defaultFor(spec);
        }
      }
    }
  }

  // SW-852: every section this command never prompts for (ingress, jira, budget, models…)
  // is carried across as is; only the keys below are rewritten.
  const newCfg = {
    ...cfg,
    version: 1,
    paths: {
      // werkmeister_root is self-derived; stored only so env.sh can export
      // WERKMEISTER_ROOT. save() keeps the stored value unless this is the installed CLI (SW-363).
      werkmeister_root: String(getSandboxRoot()),
      repos_root: resolved.repos_root,
      workspaces_root: resolved.workspaces_root,
    },
    // Preserve any hand-added overrides verbatim.
    overrides: cfg.overrides || {},
  };

  const saved = gc.save(newCfg);
  const envSh = gc.writeEnvSh(newCfg);
  // SW-866: a WERKMEISTER_CONFIG_FILE or fixture home is a scratch run; the person's shell files aren't its own.
  const shellSkip = sharedProxySkipReason();
  const zshChanged = !shellSkip && gc.ensureZshenvSources();
  const desktopChanged = gc.patchDesktopConfig();

  success(`Wrote ${saved}`);
  info(`Regenerated ${envSh}`);
  info(
    `${gc.zshenvPath()}: ` +
      (shellSkip ? `left alone (${shellSkip})` : zshChanged ? "updated" : "already sources env.sh"),
  );
  const desktopPath = gc.desktopConfigPath();
  if (fs.existsSync(desktopPath)) {
    info(
      `${path.basename(desktopPath)}: ` +
        (shellSkip
          ? `left alone (${shellSkip})`
          : desktopChanged
            ? "dropped stale env block"
            : "no env block to remove"),
    );
  }
  info("Open a new shell (or `source ~/.zshenv`) for the exports to take effect.");
  // The ✗ line above names it; the old settings are kept, and a script must see the failure.
  if (!projects.ok) process.exit(1);
}
