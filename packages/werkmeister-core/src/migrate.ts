/**
 * `werkmeister machine migrate`: move `~/.sandbox` to `~/.werkmeister` (SW-92), then
 * move what names the CLI's pre-SW-186 spellings to the noun groups.
 *
 * Readers only know `~/.werkmeister` and the post-SW-106 names, so every file
 * written under the old home or with an old name needs repair. Each step below
 * repairs one of those, detects before it writes, and is a no-op once done, so a second run
 * (or a run on a machine that was never on `~/.sandbox`) changes nothing and a
 * run that failed half-way can simply be repeated. Reports through Step objects
 * like machine_setup. The one place the CLI still reads the pre-rename names.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parse as parseYaml } from "yaml";
import { COMPOSE_FILE, LEGACY_COMPOSE_FILE } from "./compose_file.js";
import {
  configPath,
  envVar,
  expandUser,
  type GlobalConfig,
  hostSessionSkipReason,
  parseConfigFile,
  sandboxHome,
  servicesLocalYamlPath,
  servicesYamlPath,
  workspacesRoot,
} from "./config.js";
import { docker } from "./docker.js";
import { DOT_DIR, dotDir } from "./dot_dir.js";
import {
  ensureZshenvSources,
  ensureZshrcCompletion,
  envShPath,
  load,
  loadForWrite,
  patchDesktopConfig,
  removeSecret,
  renderEnvSh,
  save,
  secretsPath,
  secretValue,
  stripBlock,
  writeEnvSh,
  writeSecret,
  zshenvPath,
  zshrcPath,
} from "./global_config.js";
import {
  AGENT_STATE_EVENTS,
  workspaceAllowRules,
  workspaceAskRules,
  workspaceDenyRules,
  writePrGuardHook,
  writeWorkspaceHooks,
  writeWorkspaceModel,
  writeWorkspaceSettings,
} from "./harness/claude/hooks_gen.js";
import {
  harnessLayoutById,
  hasPermissionProbe,
  parseHarnessId,
  writePermissionProbe,
} from "./harness/layout.js";
import { issueIdOf, ProjectError, projectTracker, resolveProject } from "./issue_tracker.js";
import { TRACKER_IDS } from "./issue_trackers/types.js";
import { isJiraPlaceholder } from "./jira_auth.js";
import {
  installPrWatchSchedule,
  type PrWatchScheduleOptions,
  prWatchScheduleState,
  type Step,
} from "./machine_setup.js";
import { resolveModel } from "./model_tiers.js";
import { effectiveEntry, jiraTokenName, normalizeSite, sharedProjects } from "./projects.js";
import { syncRegistry } from "./registry_sync.js";
import { pluginSkillsDir, syncRootWorkspace } from "./root_workspace.js";
import {
  claudeProbe,
  TEMP_HOME_SCRIPT,
  tempHomeWrapper,
  workspaceScripts,
  writeFixtureWrapper,
  writeTempHomeWrapper,
} from "./temp_home.js";
import { writeWorkspaceConfig } from "./workspace_init.js";
import { readModel, readWorkspaceField } from "./workspace_prompts.js";
import { commitRecord } from "./worktrees.js";

export const LEGACY_DOT_DIR = ".sandbox";

/**
 * A running container, as far as the refusal needs to know. {@link MigrateOptions} `running`
 * returns a list of them in tests.
 *
 * @example
 * ```ts
 * import { migrate, type RunningContainer } from "werkmeister-core/sdk";
 *
 * const none: RunningContainer[] = [];
 * const steps = await migrate({ checkOnly: true, running: async () => none });
 * console.log(steps.map((s) => s.label));
 * ```
 */
export interface RunningContainer {
  /** The container name. */
  name: string;
  /** Host paths it bind-mounts. */
  mounts: string[];
  /** Compose's `com.docker.compose.project.working_dir` label, when it has one. */
  workingDir?: string;
}

/**
 * Options for {@link migrate}.
 *
 * @example
 * ```ts
 * import { migrate, type MigrateOptions } from "werkmeister-core/sdk";
 *
 * const opts: MigrateOptions = { workspaces: true, checkOnly: true };
 * for (const s of await migrate(opts)) console.log(s.ok ? "ok  " : "FAIL", s.label, s.detail);
 * ```
 */
export interface MigrateOptions {
  /** Also rename each workspace's `.sandbox/` folder to `.werkmeister/`. */
  workspaces?: boolean;
  /** Report what would change and write nothing. */
  checkOnly?: boolean;
  /** For tests: lists the running containers instead of asking Docker; resolve to null for "Docker unreachable". */
  running?: () => Promise<RunningContainer[] | null>;
  /** For tests: replaces how the scheduled PR watch is installed (launchctl or crontab). */
  prWatch?: PrWatchScheduleOptions;
  /** For tests: the plugin's skills folder the root's hand copies are checked against; null skips the check. */
  pluginSkillsDir?: string | null;
}

async function dockerRunning(): Promise<RunningContainer[] | null> {
  try {
    const list = await docker().listContainers({ filters: { status: ["running"] } });
    return list.map((c) => ({
      name: (c.Names[0] ?? c.Id).replace(/^\//, ""),
      mounts: (c.Mounts ?? []).map((m) => m.Source),
      workingDir: c.Labels?.["com.docker.compose.project.working_dir"],
    }));
  } catch {
    return null;
  }
}

const within = (p: string | undefined, dir: string) =>
  p !== undefined && (p === dir || p.startsWith(dir + path.sep));

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** *text* with every `<from>` path (not a longer name such as `.sandbox-x`) pointed at *to*. */
function repointed(text: string, from: string, to: string): string {
  return text.replace(new RegExp(`${escapeRe(from)}(?![\\w.-])`, "g"), to);
}

/** Drop the pre-SW-106 `# >>> <name> >>>` block from *file*; true when there was one. */
function retireBlock(file: string, name: string): boolean {
  if (!fs.existsSync(file)) return false;
  const text = fs.readFileSync(file, "utf8");
  return writeIfChanged(file, stripBlock(text, `# >>> ${name} >>>`, `# <<< ${name} <<<`), false);
}

/** Write *next* unless it equals what is there; true when it differs. */
function writeIfChanged(file: string, next: string, checkOnly: boolean): boolean {
  if (fs.readFileSync(file, "utf8") === next) return false;
  if (!checkOnly) fs.writeFileSync(file, next);
  return true;
}

/** Every workspace directly under *root*: a child holding `.werkmeister/` or `.sandbox/` `workspace.yml`. */
function workspaceDirs(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .sort()
    .map((name) => path.join(root, name))
    .filter((dir) =>
      [DOT_DIR, LEGACY_DOT_DIR].some((d) => fs.existsSync(path.join(dir, d, "workspace.yml"))),
    );
}

/** {@link workspacesRoot} as the pre-rename home's config.yaml sets it: nothing reads that home but migrate. */
function workspacesRootBeforeMove(legacy: string): string {
  const file = path.join(legacy, "config.yaml");
  const configured = fs.existsSync(file)
    ? (parseConfigFile(file) as GlobalConfig | null)?.paths?.workspaces_root
    : undefined;
  return configured ? path.resolve(expandUser(String(configured))) : workspacesRoot();
}

// The SDK side of `werkmeister machine migrate`.
/**
 * Upgrades a machine from older werkmeister versions: moves the tool's home
 * folder from `~/.sandbox` to `~/.werkmeister`, then rewrites config files,
 * shell setup and workspace files that still use old paths or command names.
 * Each step checks before it writes, so running it again (or on a machine
 * that needs nothing) changes nothing, and a run that failed half-way can be
 * repeated. Runs in-process, not through the werkmeister daemon.
 *
 * It refuses, changing nothing, while a running container uses the old home
 * or the workspaces folder: stop those containers first.
 *
 * @param opts - What to migrate and whether only to report; see {@link MigrateOptions}.
 * @returns One {@link Step} per check, in order. A refusal (both homes exist,
 *   containers still running, a custom config path) is a single step with `ok: false`.
 * @throws The file-system error when a move or write fails part-way; fix the
 *   cause and run it again.
 *
 * @example
 * ```ts
 * import { migrate } from "werkmeister-core/sdk";
 *
 * const steps = await migrate({ workspaces: true });
 * for (const s of steps) console.log(`${s.ok ? "✓" : "✗"} ${s.label}: ${s.detail}`);
 * if (steps.some((s) => !s.ok && !s.optional)) process.exitCode = 1;
 * ```
 */
export async function migrate(opts: MigrateOptions = {}): Promise<Step[]> {
  const checkOnly = Boolean(opts.checkOnly);
  const home = os.homedir();
  const legacy = path.join(home, LEGACY_DOT_DIR);
  const target = path.join(home, DOT_DIR);
  const would = (did: string, will: string) => (checkOnly ? will : did);

  // One that names the default path (the fixture's, SW-581) moves nothing elsewhere, so migrate runs.
  if (envVar("CONFIG_FILE") && path.resolve(configPath()) !== path.join(target, "config.yaml")) {
    return [
      {
        label: "tool home",
        ok: false,
        detail: `*_CONFIG_FILE is set (${configPath()}), so the home is not ${legacy}: nothing to move — unset it to migrate`,
      },
    ];
  }
  if (fs.existsSync(legacy) && fs.existsSync(target)) {
    return [
      {
        label: "tool home",
        ok: false,
        detail: `both ${legacy} and ${target} exist — merge them by hand, then re-run`,
      },
    ];
  }

  const wsRoot = fs.existsSync(legacy) ? workspacesRootBeforeMove(legacy) : workspacesRoot();
  const legacyWorkspaces = opts.workspaces
    ? workspaceDirs(wsRoot).filter(
        (dir) =>
          fs.existsSync(path.join(dir, LEGACY_DOT_DIR)) && !fs.existsSync(path.join(dir, DOT_DIR)),
      )
    : [];

  // Only a move or a rename can break a running container; repointing files cannot.
  if (fs.existsSync(legacy) || legacyWorkspaces.length) {
    const running = await (opts.running ?? dockerRunning)();
    const blocking = (running ?? []).filter(
      (c) => c.mounts.some((m) => within(m, legacy)) || within(c.workingDir, wsRoot),
    );
    if (blocking.length) {
      return [
        {
          label: "containers",
          ok: false,
          detail:
            `still running: ${blocking.map((c) => c.name).join(", ")} — stop them ` +
            "(`werkmeister feature stop <feature>`, `werkmeister infra down`) and re-run; nothing was changed",
        },
      ];
    }
  }

  const steps: Step[] = [];

  const moving = fs.existsSync(legacy);
  if (moving) {
    if (!checkOnly) fs.renameSync(legacy, target);
    steps.push({
      label: "tool home",
      ok: true,
      detail: would(`moved ${legacy} → ${target}`, `would move ${legacy} → ${target}`),
    });
  } else {
    steps.push({
      label: "tool home",
      ok: true,
      detail: fs.existsSync(target) ? `already at ${target}` : "no tool home yet — nothing to move",
    });
  }
  // In --check nothing moved, so the files below are still read from the old home.
  const homeNow = checkOnly && moving ? legacy : target;

  // config.yaml as text, so comments and key order survive; values may be `~/…` or absolute.
  const config = path.join(homeNow, "config.yaml");
  let configChanged = false;
  if (fs.existsSync(config)) {
    const text = fs.readFileSync(config, "utf8");
    const next = repointed(repointed(text, legacy, target), `~/${LEGACY_DOT_DIR}`, `~/${DOT_DIR}`)
      .replace(/^(\s*)sandbox_root:/m, "$1werkmeister_root:")
      .replace(/^(\s*)sandbox_issues_project:/m, "$1werkmeister_issues_project:");
    configChanged = writeIfChanged(config, next, checkOnly);
  }
  steps.push({
    label: "config.yaml",
    ok: true,
    detail: configChanged
      ? would("repointed paths and renamed keys", "would repoint paths and rename keys")
      : "no paths under the old home, no pre-rename keys",
  });

  if (checkOnly) {
    // env.sh, ~/.zshenv and the registry are rendered from the moved home; say what a run does.
    steps.push({ label: "env.sh, ~/.zshenv, services.yaml", ok: true, detail: "would regenerate" });
  } else if (fs.existsSync(target)) {
    const envSh = envShPath();
    const envChanged =
      !fs.existsSync(envSh) || fs.readFileSync(envSh, "utf8") !== renderEnvSh(load());
    if (envChanged) writeEnvSh(load());
    steps.push({
      label: "env.sh",
      ok: true,
      detail: envChanged ? `regenerated ${envSh}` : "up to date",
    });
    const oldEnvBlock = retireBlock(zshenvPath(), "sandbox config");
    steps.push({
      label: "~/.zshenv",
      ok: true,
      detail:
        ensureZshenvSources() || oldEnvBlock
          ? `source block now reads ${target}/env.sh`
          : "up to date",
    });
    if (retireBlock(zshrcPath(), "sandbox completion")) {
      ensureZshrcCompletion();
      steps.push({ label: "~/.zshrc", ok: true, detail: "completion now for werkmeister and w9r" });
    }
    // Volume specs name the CLI checkout as ${SANDBOX_ROOT} until SW-106; services.yaml is
    // regenerated from fragments right after, services.local.yaml is the person's own.
    const rooted = [servicesYamlPath(), servicesLocalYamlPath()].filter(
      (file) =>
        fs.existsSync(file) &&
        writeIfChanged(
          file,
          fs.readFileSync(file, "utf8").replaceAll("${SANDBOX_ROOT}", "${WERKMEISTER_ROOT}"),
          false,
        ),
    );
    if (rooted.length) {
      steps.push({
        label: "volume specs",
        ok: true,
        detail: `\${SANDBOX_ROOT} → \${WERKMEISTER_ROOT} in ${rooted.join(", ")}`,
      });
    }
    steps.push(...syncRegistry());
  }

  // Its log path is the home; in --check before the move, `current` is judged against the old one.
  const prLabel = "pr-watch schedule";
  // crontab isn't scoped by HOME: a fixture or temp-HOME run must not rewrite the caller's real one (SW-581, SW-1054).
  const prSkip = hostSessionSkipReason();
  const prWatch = prSkip ? undefined : prWatchScheduleState(opts.prWatch);
  if (!prWatch) {
    steps.push({ label: prLabel, ok: true, detail: `skipped (${prSkip})` });
  } else if (!prWatch.installed) {
    steps.push({ label: prLabel, ok: true, detail: "not installed" });
  } else if (prWatch.current && !(checkOnly && moving)) {
    steps.push({ label: prLabel, ok: true, detail: "up to date" });
  } else if (checkOnly) {
    steps.push({ label: prLabel, ok: true, detail: `would reinstall ${prWatch.where}` });
  } else {
    const r = installPrWatchSchedule(opts.prWatch);
    steps.push({ label: prLabel, ok: r.ok, detail: r.lines[0] ?? "" });
  }

  // Compose bind-mounts carry the home as an absolute path. A path rewrite, not a
  // re-render: re-rendering needs slot allocation, and `up` already re-renders a stale file.
  const composeChanged: string[] = [];
  for (const dir of workspaceDirs(wsRoot)) {
    for (const name of [COMPOSE_FILE, LEGACY_COMPOSE_FILE]) {
      const file = path.join(dir, name);
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, "utf8");
      if (writeIfChanged(file, repointed(text, legacy, target), checkOnly))
        composeChanged.push(file);
    }
  }
  steps.push({
    label: "workspace compose files",
    ok: true,
    detail: composeChanged.length
      ? `${would("repointed", "would repoint")} ${composeChanged.length}: ${composeChanged.map((f) => path.relative(wsRoot, f)).join(", ")}`
      : "none mount the old home",
  });

  if (opts.workspaces) {
    if (!checkOnly) {
      for (const dir of legacyWorkspaces) {
        fs.renameSync(path.join(dir, LEGACY_DOT_DIR), path.join(dir, DOT_DIR));
      }
    }
    steps.push({
      label: "workspace dot-dirs",
      ok: true,
      detail: legacyWorkspaces.length
        ? `${would("renamed", "would rename")} .sandbox/ → .werkmeister/ in ${legacyWorkspaces.map((d) => path.basename(d)).join(", ")}; ` +
          "their CLAUDE.md and contexts say .sandbox/ until each one's next `werkmeister workspace init`"
        : "none left on .sandbox/",
    });
  }

  if (moving && !checkOnly) {
    steps.push({
      label: "shared infra",
      ok: true,
      detail:
        "its files moved as they are (no host paths in them); the next `werkmeister infra connect` mounts them from the new home",
    });
  }
  // A home half-moved is not one to rewrite settings in.
  if (steps.every((s) => s.ok))
    steps.push(
      ...nounGroupSteps(wsRoot, checkOnly),
      modelStep(wsRoot, checkOnly),
      projectsStep(checkOnly),
      // After projectsStep: the block renders from the migrated projects. Never adds to a hand-written file.
      ...syncRootWorkspace(checkOnly, {
        root: wsRoot,
        pluginSkillsDir:
          opts.pluginSkillsDir !== undefined ? opts.pluginSkillsDir : pluginSkillsDir(),
      }),
    );
  return steps;
}

// What the CLI wrote with a pre-SW-186 spelling: hook commands.
const PRE_SW186_HOOK = /werkmeister (?:hooks (?:gate|pr-guard|agent-state)|stop --if-idle)/;

function readJson(file: string): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** True when *dir*'s hooks or permission rules are out of date, or its with-temp-home differs from this CLI's (SW-416). */
function workspaceStale(dir: string): boolean {
  const settingsFile = path.join(dir, ".claude", "settings.json");
  // Never inited by this CLI: `workspace init` writes it, not migrate.
  if (!fs.existsSync(settingsFile)) return false;
  const settings = readJson(settingsFile);
  const has = (key: "allow" | "deny" | "ask") =>
    new Set<string>(settings?.["permissions"]?.[key] ?? []);
  const allow = has("allow");
  const deny = has("deny");
  const ask = has("ask");
  const wrapper = tempHomeWrapper(dir);
  // SW-487 added agent-state events: a workspace hooked before it misses permission and subagent events.
  const hooks: Record<string, unknown> = settings?.["hooks"] ?? {};
  const agentState = (e: string) => JSON.stringify(hooks[e] ?? []).includes("agent-state");
  const missingEvents =
    Object.keys(hooks).some(agentState) &&
    !JSON.stringify(hooks).includes("WERKMEISTER_HOOK_HARNESS=codex") &&
    AGENT_STATE_EVENTS.some((e) => !agentState(e));
  const wanted = workspaceAllowRules(dir);
  // SW-521: a rule werkmeister recorded but no longer generates (`Bash(node:*)`) stays allowed until a refresh.
  const record = readJson(path.join(dotDir(dir), "claude-permissions.json"));
  const recorded: string[] = record?.["allow"] ?? [];
  const askWanted = workspaceAskRules(dir);
  // SW-842: an ask the machine opt-out no longer wants is stale too, so migrate removes it.
  const recordedAsk: string[] = record?.["ask"] ?? [];
  return (
    missingEvents ||
    PRE_SW186_HOOK.test(fs.readFileSync(settingsFile, "utf8")) ||
    wanted.some((r) => !allow.has(r)) ||
    recorded.some((r) => !wanted.includes(r)) ||
    workspaceDenyRules(dir).some((r) => !deny.has(r)) ||
    askWanted.some((r) => !ask.has(r)) ||
    recordedAsk.some((r) => !askWanted.includes(r)) ||
    (fs.existsSync(wrapper) && fs.readFileSync(wrapper, "utf8") !== TEMP_HOME_SCRIPT)
  );
}

/**
 * SW-161: drop the pre-rename `SANDBOX_MCP_TOKEN` and set `WERKMEISTER_MCP_TOKEN` from
 * the server-owned token file, never the old value (it no longer matches the server).
 */
function secretsStep(checkOnly: boolean): Step {
  const label = "secrets.env";
  const file = secretsPath();
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (!/^\s*SANDBOX_MCP_TOKEN=/m.test(text)) {
    return { label, ok: true, detail: "no pre-rename keys" };
  }
  const tokenFile = path.join(sandboxHome(), "mcp-token");
  const token = fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, "utf8").trim() : "";
  if (!token) {
    return {
      label,
      ok: false,
      detail: `SANDBOX_MCP_TOKEN is stale and ${tokenFile} does not exist yet — run \`werkmeister infra connect\`, then re-run`,
    };
  }
  const kept = text
    .split("\n")
    .filter((l) => !/^\s*(?:SANDBOX|WERKMEISTER)_MCP_TOKEN=/.test(l))
    .join("\n")
    .replace(/\n*$/, "\n");
  writeIfChanged(file, `${kept}WERKMEISTER_MCP_TOKEN=${token}\n`, checkOnly);
  return {
    label,
    ok: true,
    detail: `${checkOnly ? "would replace" : "replaced"} SANDBOX_MCP_TOKEN with WERKMEISTER_MCP_TOKEN from ${tokenFile}`,
  };
}

/** SW-577: a workspace that records no model gets its harness's default-tier model, so no session falls to the harness default. */
function modelStep(wsRoot: string, checkOnly: boolean): Step {
  const label = "workspace models";
  const wrote: string[] = [];
  const failed: string[] = [];
  for (const dir of workspaceDirs(wsRoot).filter((d) => fs.existsSync(path.join(d, DOT_DIR)))) {
    if (readModel(dir)) continue;
    try {
      const harness = parseHarnessId(readWorkspaceField(dir, "harness"));
      const { model, tier } = resolveModel(null, harness);
      if (!model) continue; // a harness that takes no model (mcp)
      if (!checkOnly) {
        writeWorkspaceConfig(dir, { model });
        // Only the model, and only into a settings.json init already wrote: regenerating the rest would
        // rewrite rules and hooks of workspaces in use; a workspace with none gets it from its next init.
        const { settingsFile } = harnessLayoutById(harness);
        if (settingsFile && fs.existsSync(path.join(dir, settingsFile)))
          writeWorkspaceModel(dir, model);
      }
      wrote.push(`${path.basename(dir)}: ${model} (${tier})`);
    } catch (e) {
      failed.push(`${path.basename(dir)}: ${(e as Error).message}`);
    }
  }
  const verb = checkOnly ? "would write" : "wrote";
  const parts = [
    ...(wrote.length ? [`${verb} ${wrote.length}: ${wrote.join(", ")}`] : []),
    ...failed,
  ];
  return {
    label,
    ok: !failed.length,
    detail: parts.join("; ") || "every workspace records a model",
  };
}

/** SW-186: each workspace's hooks, permission rules and with-temp-home; secrets; Claude Desktop. */
function nounGroupSteps(wsRoot: string, checkOnly: boolean): Step[] {
  const dirs = workspaceDirs(wsRoot).filter((d) => fs.existsSync(path.join(d, DOT_DIR)));
  const stale = dirs.filter(workspaceStale);
  // SW-1560: outside workspaceStale, which reads .claude/settings.json: most of these workspaces have none.
  const probes = dirs.filter((d) => !hasPermissionProbe(d) && fs.existsSync(claudeProbe(d)));
  if (!checkOnly) {
    for (const dir of probes) {
      writePermissionProbe(dir);
      commitRecord(dir, "chore: remove claude-probe", workspaceScripts(dir));
    }
    for (const dir of stale) {
      // The gate and PR guard belong to the strategy: re-spell the ones it has, add none.
      const hooks = fs.readFileSync(path.join(dir, ".claude", "settings.json"), "utf8");
      if (/werkmeister hooks gate/.test(hooks)) writeWorkspaceHooks(dir);
      else if (/werkmeister hooks pr-guard/.test(hooks)) writePrGuardHook(dir);
      writeWorkspaceSettings(dir);
      if (fs.existsSync(tempHomeWrapper(dir))) {
        writeTempHomeWrapper(dir);
        writeFixtureWrapper(dir);
        writePermissionProbe(dir);
      }
      // All tracked: left uncommitted, a run's `git commit -a` swept them into a stage commit (SW-1244).
      commitRecord(
        dir,
        "chore: regenerate workspace scripts",
        [
          ".claude/settings.json",
          ".werkmeister/claude-permissions.json",
          ...workspaceScripts(dir),
        ].filter((p) => fs.existsSync(path.join(dir, p))),
      );
    }
  }
  const names = (list: string[]) => list.map((d) => path.basename(d)).join(", ");
  // SW-122: containers export only WERKMEISTER_FEATURE, and a `.env` without it is init's to render.
  const oldEnv = dirs.filter((d) => {
    const env = path.join(d, ".env");
    return fs.existsSync(env) && !/^WERKMEISTER_FEATURE=/m.test(fs.readFileSync(env, "utf8"));
  });
  const desktop = patchDesktopConfig(undefined, checkOnly);
  return [
    {
      label: "workspace hooks and permission rules",
      ok: true,
      detail: stale.length
        ? `${checkOnly ? "would rewrite" : "rewrote"} ${stale.length}: ${names(stale)}`
        : "every workspace uses the noun-group spellings",
    },
    ...(probes.length
      ? [
          {
            label: "claude-probe",
            ok: true,
            detail: `${checkOnly ? "would remove" : "removed"} it from ${probes.length} on a harness it can't test; run \`werkmeister workspace init\` there to refresh the rules that name it: ${names(probes)}`,
          },
        ]
      : []),
    secretsStep(checkOnly),
    {
      label: "Claude Desktop config",
      ok: true,
      detail: desktop
        ? `${checkOnly ? "would launch" : "now launches"} \`werkmeister internal mcp\``
        : "up to date",
    },
    ...(oldEnv.length
      ? [
          {
            label: "feature env",
            ok: true,
            optional: true,
            detail: `${oldEnv.length} export no WERKMEISTER_FEATURE — run \`werkmeister workspace init\` in ${names(oldEnv)}`,
          },
        ]
      : []),
  ];
}

/** projectsStep's detail when the machine needs nothing. */
export const PROJECTS_UP_TO_DATE = "nothing to migrate";

// The pre-projects status keys: the map, and its flat aliases (pre-SW-27, SW-24's).
const STATUS_ALIASES: Record<string, string> = {
  issue_progress_status: "in_progress",
  issue_review_status: "in_review",
  issue_done_status: "done",
};
const OLD_OVERRIDES = ["issue_tracker", "issue_statuses", ...Object.keys(STATUS_ALIASES)];

const isDict = (v: unknown): v is Record<string, any> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string =>
  typeof v === "string" || typeof v === "number" ? String(v).trim() : "";

/**
 * The machine-wide issue tracker (`overrides.issue_tracker`, `jira:`, `JIRA_API_TOKEN`,
 * `overrides.issue_statuses`) becomes per-project config, and every workspace records its
 * project (design: per-project issue trackers, "Migration", rules 1-5 in order). Never prints
 * a token; with *checkOnly* it writes nothing.
 */
export function projectsStep(checkOnly: boolean): Step & { changed: boolean } {
  const label = "config projects";
  let cfg: Record<string, any>;
  try {
    cfg = loadForWrite();
  } catch (e) {
    return { label, ok: false, changed: false, detail: (e as Error).message };
  }
  const will = (done: string, todo: string) => (checkOnly ? `would ${todo}` : done);
  const changes: string[] = [];
  // For the person to act on: shown on every run, but nothing a write here would clear.
  const notes: string[] = [];
  const overrides: Record<string, any> = isDict(cfg.overrides) ? cfg.overrides : {};
  const jira = isDict(cfg.jira) ? cfg.jira : null;
  const oldKeys = [
    ...(jira ? ["jira:"] : []),
    ...OLD_OVERRIDES.filter((k) => k in overrides).map((k) => `overrides.${k}`),
  ];
  const projects: Record<string, any> = isDict(cfg.projects) ? cfg.projects : {};
  const jiraSite = jira ? normalizeSite(text(jira.base_url)) : null;
  const jiraEmail = jira ? text(jira.email) : "";

  const shared = sharedProjects(cfg);
  /** A project's Jira site, its shared entry's included; "" when it has none. */
  const siteOf = (name: string, p: unknown): string => {
    const e = effectiveEntry(name, p, shared);
    return isDict(e) && isDict(e.tracker) && e.tracker.id === "jira" ? text(e.tracker.site) : "";
  };

  // 1. Jira projects without site/email take them from jira:; never overwritten.
  const filled: string[] = [];
  for (const [name, p] of Object.entries(projects)) {
    const t = isDict(p) && isDict(p.tracker) ? p.tracker : null;
    if (t?.id !== "jira") continue;
    const add = {
      ...(!siteOf(name, p) && jiraSite ? { site: jiraSite } : {}),
      ...(!text(t.email) && jiraEmail ? { email: jiraEmail } : {}),
    };
    if (!Object.keys(add).length) continue;
    Object.assign(t, add);
    filled.push(name);
  }
  if (filled.length)
    changes.push(`${will("filled", "fill")} site/email of ${filled.join(", ")} from jira:`);

  // 2. JIRA_API_TOKEN (or one never moved out of jira:) goes under the site's name.
  const secretOld = secretValue("JIRA_API_TOKEN");
  const oldToken = secretOld ?? (text(jira?.api_token) || undefined);
  const sites = new Set(
    Object.entries(projects)
      .map(([name, p]) => normalizeSite(siteOf(name, p)))
      .filter((s): s is string => !!s),
  );
  const site = jiraSite ?? (sites.size === 1 ? [...sites][0] : null);
  const tokenName = site ? jiraTokenName(site) : "";
  const current = tokenName ? secretValue(tokenName) : undefined;
  let renameToken = false;
  let dropOld = false;
  let keepOldInSecrets = false;
  if (oldToken && !site) {
    keepOldInSecrets = !secretOld;
    notes.push(
      "kept JIRA_API_TOKEN: no Jira site to file it under; add a project with `werkmeister project add`",
    );
  } else if (oldToken && (!current || isJiraPlaceholder(current))) {
    renameToken = dropOld = true;
    changes.push(`${will("renamed", "rename")} JIRA_API_TOKEN to ${tokenName}`);
  } else if (oldToken && current === oldToken) {
    dropOld = !!secretOld;
    if (dropOld) changes.push(`${will("removed", "remove")} JIRA_API_TOKEN (same as ${tokenName})`);
  } else if (oldToken) {
    keepOldInSecrets = !secretOld; // one only in jira:, which goes below
    notes.push(
      `kept JIRA_API_TOKEN: it differs from ${tokenName}; remove the one you don't use from secrets.env`,
    );
  }

  // 3. Stamp every workspace without project: with the project holding its ref, else the old tracker.
  // Only while the old settings are here (or workspaces but no projects: yet): later workspaces are
  // create's, and a new machine's first project is `project add`'s. A machine whose projects are all
  // shared has no projects: of its own, and never had an old tracker to turn into `main`; a refused
  // shared file may hold some, so it doesn't count as none.
  const dirs = workspaceDirs(workspacesRoot()).filter((d) => fs.existsSync(path.join(d, DOT_DIR)));
  const noProjects =
    !isDict(cfg.projects) && !shared.problem && !Object.keys(shared.entries).length;
  const pending = oldKeys.length > 0 || (noProjects && dirs.length > 0);
  const stamps: [string, string][] = [];
  const defaultName = Object.entries(projects).find(
    ([, p]) => isDict(p) && p.default === true,
  )?.[0];
  for (const dir of pending ? dirs : []) {
    const ws = path.basename(dir);
    let data: unknown;
    try {
      data = parseYaml(fs.readFileSync(path.join(dotDir(dir), "workspace.yml"), "utf8"));
    } catch (e) {
      notes.push(`not stamped: ${ws}: its workspace.yml does not read (${(e as Error).message})`);
      continue;
    }
    if (!isDict(data) || text(data.project)) continue;
    const ref = issueIdOf(data);
    if (!ref) {
      stamps.push([dir, defaultName ?? "main"]);
      continue;
    }
    try {
      const p = resolveProject({ text: ref }, cfg);
      const t = projectTracker(p);
      const parsed = t.parseRef(ref);
      // resolveProject falls back to the default; only a project whose scope holds the ref counts.
      stamps.push([dir, parsed && t.holds(parsed) ? p.name : "main"]);
    } catch (e) {
      if (!(e instanceof ProjectError)) throw e;
      if (e.ambiguous)
        notes.push(
          `not stamped: ${ws} (${e.message}): set project: in its workspace.yml or pass --project`,
        );
      else stamps.push([dir, "main"]); // nothing fits: the old machine tracker had it
    }
  }

  // 4. The old machine tracker becomes `main`, when a workspace needs it or there are no projects.
  // A main already there (an earlier run that stopped part-way) is used as it is.
  const trackerId = (TRACKER_IDS as readonly string[]).includes(overrides.issue_tracker)
    ? overrides.issue_tracker
    : "jira";
  const needMain =
    pending && (stamps.some(([, n]) => n === "main") || !Object.keys(projects).length);
  const haveMain = isDict(projects.main);
  if (needMain && "main" in projects && projects.main?.tracker?.id !== trackerId)
    return {
      label,
      ok: false,
      changed: false,
      detail: `projects.main is not the old ${trackerId} tracker; rename it, then re-run`,
    };
  const createMain = needMain && !haveMain;
  if (createMain) {
    const statuses: Record<string, unknown> = isDict(overrides.issue_statuses)
      ? { ...overrides.issue_statuses }
      : {};
    for (const [alias, point] of Object.entries(STATUS_ALIASES))
      if (alias in overrides && !(point in statuses)) statuses[point] = overrides[alias];
    const tracker =
      trackerId === "jira"
        ? {
            id: "jira",
            ...(jiraSite ? { site: jiraSite } : {}),
            ...(jiraEmail ? { email: jiraEmail } : {}),
          }
        : { id: "github" };
    // Raw, not addProject: an incomplete Jira main is kept, and loadProjects names it until fixed.
    projects.main = {
      tracker,
      ...(Object.keys(statuses).length ? { issue_statuses: statuses } : {}),
      ...(defaultName ? {} : { default: true }),
    };
    cfg.projects = projects;
    const hasToken = !!current && !isJiraPlaceholder(current);
    if (
      trackerId === "jira" &&
      (!jiraSite || !jiraEmail || !(hasToken || (renameToken && jiraSite)))
    )
      notes.push(
        "projects.main has no Jira site, email or token: supply them with `werkmeister project add main`",
      );
    changes.push(
      `${will("created", "create")} project main (${trackerId}${defaultName ? "" : ", default"})`,
    );
  }
  if (stamps.length)
    changes.push(
      `${will("stamped", "stamp")} ${stamps.map(([d, n]) => `${path.basename(d)} → ${n}`).join(", ")}`,
    );
  // 5. The old settings go (werkmeister_issues_project stays), last: they are what marks the run unfinished.
  if (oldKeys.length) changes.push(`${will("removed", "remove")} ${oldKeys.join(", ")}`);
  const changed = changes.length > 0;
  const detail = (extra: string[] = []) =>
    [...extra, ...changes, ...notes].join("; ") || PROJECTS_UP_TO_DATE;
  if (checkOnly || !changed) return { label, ok: true, changed, detail: detail() };

  // Secrets first: a jira: api_token leaves config.yaml at the first save.
  if (renameToken && oldToken) writeSecret(tokenName, oldToken);
  if (keepOldInSecrets && oldToken) writeSecret("JIRA_API_TOKEN", oldToken);
  if (jira) delete jira.api_token; // its value is in secrets.env now, under one name or the other
  if (filled.length || createMain) save(cfg);
  const failed: string[] = [];
  for (const [dir, name] of stamps) {
    try {
      writeWorkspaceConfig(dir, { project: name });
    } catch (e) {
      failed.push(`${path.basename(dir)}: ${(e as Error).message}`);
    }
  }
  // A stamp that failed keeps the old keys, so the next run retries it.
  if (failed.length)
    return {
      label,
      ok: false,
      changed,
      detail: detail([`could not stamp ${failed.join(", ")}; fix and re-run (old settings kept)`]),
    };
  if (oldKeys.length) {
    delete cfg.jira;
    for (const k of OLD_OVERRIDES) delete overrides[k];
    save(cfg);
  }
  if (dropOld) removeSecret("JIRA_API_TOKEN");
  return { label, ok: true, changed, detail: detail() };
}
