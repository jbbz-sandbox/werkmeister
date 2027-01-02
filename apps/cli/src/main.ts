#!/usr/bin/env node
/**
 * Werkmeister CLI
 *
 * A human-gated software factory: many agents develop features at once
 * (12 slots by default) and stop at a gate for a person to decide what to build, whether it
 * is right, and when it ships. Each feature runs
 * only the services it modifies locally, with everything else
 * port-forwarded from k8s.
 *
 * Usage: werkmeister <noun> <verb> [args] (SW-186). `werkmeister --help` lists the
 * nouns, `werkmeister <noun> --help` their verbs; both come from SPECS below.
 *
 * Feature name can be omitted if FEATURE is set in a .env file in the cwd.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Argument, Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { Colors } from "werkmeister-core/colors";
import { COMPOSE_FILE } from "werkmeister-core/compose_file";
import { envVar } from "werkmeister-core/config";
import { buildOf, expectDaemonBuild } from "werkmeister-core/daemon_client";
import { SandboxError, WORKSPACE_ERROR_CODE } from "werkmeister-core/errors";
import { findWorkspaceRoot } from "werkmeister-core/gate";
import { candidateWorkspaceRoots } from "werkmeister-core/global_config";
// `./strategies/types` isn't its own package export, and `./strategies`
// pulls in the registry (fs/proc/reporter/jit/icm) — accepted here since
// werkmeister-core is already this CLI's core dependency and every command
// module loads far more of it on demand.
import { HARNESS_IDS } from "werkmeister-core/harness";
import {
  createLogger,
  currentLogger,
  type Logger,
  logWorkspaceDir,
  resolveLevel,
  withLogger,
} from "werkmeister-core/logger";
import { workspaceBindings } from "werkmeister-core/metrics";
import { error, ttyReporter, withReporter } from "werkmeister-core/reporter";
import { STRATEGY_IDS } from "werkmeister-core/strategies";
import { appEntryPath, MCP } from "werkmeister-core/web_servers";
import abandonHelp from "./commands/abandon.help.md";
import budgetHelp from "./commands/budget.help.md";
import cacheHelp from "./commands/cache.help.md";
import cleanHelp from "./commands/clean.help.md";
import closeOutHelp from "./commands/close-out.help.md";
import codeHelp from "./commands/code.help.md";
import configHelp from "./commands/config.help.md";
import connectHelp from "./commands/connect.help.md";
import daemonHelp from "./commands/daemon.help.md";
import dashboardHelp from "./commands/dashboard.help.md";
import detectHelp from "./commands/detect.help.md";
import downHelp from "./commands/down.help.md";
import evalHelp from "./commands/eval.help.md";
import hooksHelp from "./commands/hooks.help.md";
import ingestLoginHelp from "./commands/ingest_login.help.md";
import initWorkspaceHelp from "./commands/init-workspace.help.md";
import interceptHelp from "./commands/intercept.help.md";
import issueHelp from "./commands/issue.help.md";
import listWorkspacesHelp from "./commands/list-workspaces.help.md";
import logsHelp from "./commands/logs.help.md";
import mcpHelp from "./commands/mcp.help.md";
import metricsHelp from "./commands/metrics.help.md";
import migrateHelp from "./commands/migrate.help.md";
import notesHelp from "./commands/notes.help.md";
import openHelp from "./commands/open.help.md";
import optimizeHelp from "./commands/optimize.help.md";
import pauseHelp from "./commands/pause.help.md";
import prHelp from "./commands/pr.help.md";
import projectHelp from "./commands/project.help.md";
import proxyReloadHelp from "./commands/proxy-reload.help.md";
import registryHelp from "./commands/registry.help.md";
import removeHelp from "./commands/remove.help.md";
import removeWorkspaceHelp from "./commands/remove-workspace.help.md";
import restartHelp from "./commands/restart.help.md";
import resumeHelp from "./commands/resume.help.md";
import serveHelp from "./commands/serve.help.md";
import servicesHelp from "./commands/services.help.md";
import setupHelp from "./commands/setup.help.md";
import skillsHelp from "./commands/skills.help.md";
import standardsHelp from "./commands/standards.help.md";
import startArgsHelp from "./commands/start-args.help.md";
import startingPromptHelp from "./commands/starting-prompt.help.md";
import statsHelp from "./commands/stats.help.md";
import statusHelp from "./commands/status.help.md";
import stopHelp from "./commands/stop.help.md";
import testHelp from "./commands/test.help.md";
import tokensHelp from "./commands/tokens.help.md";
import upHelp from "./commands/up.help.md";
import waitLoadHelp from "./commands/wait-load.help.md";
import workflowExportHelp from "./commands/workflow-export.help.md";
import workspaceHelp from "./commands/workspace.help.md";
import workspaceContextHelp from "./commands/workspace-context.help.md";
import { BUILD_STAMP, staleBuildWarning } from "./lib/build_freshness.js";
import { installDefaultInterrupt } from "./lib/interrupt.js";

// Repo root (contains infra/, docs/, dist/). Exported as WERKMEISTER_ROOT for the
// config loaders.
const _REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (!envVar("ROOT")) {
  process.env.WERKMEISTER_ROOT = _REPO_ROOT;
}

const BANNER = `${Colors.BOLD}Werkmeister CLI${Colors.RESET}
Human-gated software factory
`;

/**
 * The parsed-argument bag handed to every command module's run().
 * Keys use snake_case names so command modules read
 * `args.issue_id` etc. verbatim.
 */
export type Namespace = Record<string, unknown>;

// Root --help sections, in this order (commander orders sections by first registration).
const GROUPS = [
  "Features:",
  "Workspaces:",
  "PRs and issues:",
  "Services and infra:",
  "Agent context:",
  "Machine:",
  "Internal:",
] as const;

// SW-186: the pre-noun-group spellings warn until this release, then go (three minor releases).
const REMOVE_IN = "0.58.0";

// The `<noun>` level of `werkmeister <noun> <verb>` (SW-186, proposal 1.3).
const NOUNS: Record<string, { description: string; help?: string; alias?: string }> = {
  feature: { description: "Run a feature's containers: up, down, stop, logs, test and the rest" },
  workspace: {
    description: "Create, reconcile, list, open and close workspaces",
    alias: "ws",
  },
  pr: {
    description:
      "Open and track this workspace's PRs from its PR files (docs/workspace-lifecycle.md)",
    help: prHelp,
  },
  issue: {
    description:
      "Read, update or file an issue in a project's issue tracker (see `werkmeister project list`)",
    help: issueHelp,
  },
  project: {
    description:
      "The projects in config.yaml: each names an issue tracker (Jira site or GitHub), its scope and board",
    help: projectHelp,
  },
  workflow: { description: "ICM workflow templates: export a workspace's stages as one" },
  eval: {
    description: "Run a suite of small tickets with a real agent, score each run, compare two runs",
    help: evalHelp,
  },
  infra: { description: "Shared infrastructure: Caddy, k8s port-forwards and Telepresence" },
  machine: { description: "Machine-wide setup, config, migration and housekeeping" },
  budget: {
    description:
      "The scheduler's budget, the slots held, the features Waiting for room, and whether a workspace fits",
    help: budgetHelp,
  },
  daemon: { description: "The host daemon (the MCP server on port 3002)", help: daemonHelp },
  metrics: { description: "The local metrics event log under ~/.werkmeister/metrics" },
  internal: { description: "Hook, tool and sibling-app entry points; not typed by people" },
};

type CommandSpec = {
  /** `<noun> <verb>`, or one word for a command that takes its own `<action>` (`skills check`). */
  name: string;
  group: (typeof GROUPS)[number];
  /** The command's help.md, bundled as text (esbuild.mjs) and printed after its options. */
  help: string;
  /**
   * Import the command module. A thunk around a *literal* specifier, not a
   * `./commands/${name}.js` built from a string field: only the literal form is
   * resolved by tsc and by the esbuild bundle the published package ships
   * (note 038 — a computed specifier compiles and bundles clean while resolving
   * nowhere, which is how the same class of bug survived three PRs).
   */
  load: (args: Namespace) => Promise<{ run: (args: Namespace) => void | Promise<void> }>;
  configure: (cmd: Command) => void;
  // Map commander (positionals, opts) → the args namespace.
  namespace: (args: unknown[], opts: Record<string, unknown>) => Namespace;
  /** The pre-SW-186 top-level spelling: hidden, warns until REMOVE_IN, then runs this spec. */
  old?: string;
  /**
   * A pre-SW-186 command kept whole because its flags now split across several
   * commands (`stop --if-idle`): hidden, and warns naming the spelling this returns.
   */
  deprecated?: (args: Namespace) => string;
};

const deprecation = (old: string, now: string) =>
  `werkmeister: '${old}' is deprecated and will be removed in ${REMOVE_IN}; use 'werkmeister ${now}'. ` +
  "Run 'werkmeister machine migrate' to update hooks and permission rules.";

/** SW-1195: options `workspace new` passes through to `workspace init`, declared once for both. */
function addWorkspaceInitOptions(cmd: Command): void {
  cmd
    .addOption(
      new Option(
        "--work-type <type>",
        "Kind of work: feature, bugfix, refactor, spike, incident, w9r-extension, or a type from a " +
          ".werkmeister/workflows/ folder; selects the ICM stages and seeds the JIT first-phase handoff note " +
          "(env: WERKMEISTER_WORK_TYPE; config: work_type).",
      ).argParser((v: string) => {
        // SW-1469: the form's pattern (workspace_prompts.ts), not a list: repo and user workflow types are valid too.
        // An unknown well-formed type still gets the feature stages and init's warning.
        if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(v))
          throw new InvalidArgumentError(
            "use a lowercase, hyphen-separated work type, e.g. feature or review.",
          );
        return v;
      }),
    )
    .addOption(
      new Option(
        "--context-strategy <id>",
        "Context layer to generate: icm (staged folders; the supported strategy) or jit (experimental: skills, hooks, notes). " +
          "(env: WERKMEISTER_CONTEXT_STRATEGY; config: context_strategy).",
      ).choices([...STRATEGY_IDS]),
    )
    .addOption(
      new Option(
        "--harness <id>",
        "Agent harness that reads the workspace: claude, mcp, codex, opencode or cursor. " +
          "All get AGENTS.md; claude adds a one-line CLAUDE.md import, .claude/ and hooks, the others .agents/skills. " +
          "Also written: codex .codex/hooks.json and .codex/config.toml; opencode opencode.json and a hooks plugin; " +
          "cursor .cursor/hooks.json and .cursor/mcp.json; mcp no hooks. " +
          "(env: WERKMEISTER_HARNESS; config: harness).",
      ).choices([...HARNESS_IDS]),
    )
    .option(
      "--autonomous",
      "Run an icm workspace stage-to-PR with no human checks, and allow the Bash calls a " +
        "headless session needs (env: WERKMEISTER_AUTONOMOUS; config: autonomous).",
    )
    .option(
      "--model <tier|model>",
      "Model tier (small, mid, frontier, advanced_frontier) or an explicit model; blank = " +
        "models.default_tier in ~/.werkmeister/config.yaml (frontier) (env: WERKMEISTER_MODEL; config: model).",
    )
    .option(
      "--auto-stop",
      "Stop this workspace's feature containers when a Claude session in it ends and no " +
        "other is open (a SessionEnd hook; env: WERKMEISTER_AUTO_STOP; config: auto_stop).",
    );
}

/** SW-1195: the namespace fields both workspace commands map the same way. */
const workspaceInitNamespace = (o: Record<string, unknown>) => ({
  test_path: o.testPath ?? null,
  description: o.description ?? null,
  starting_prompt: o.startingPrompt ?? null,
  work_type: o.workType ?? null,
  context_strategy: o.contextStrategy ?? null,
  harness: o.harness ?? null,
  autonomous: o.autonomous ?? null,
  model: o.model ?? null,
  auto_stop: o.autoStop ?? null,
});

function wholeNumber(v: string): number {
  if (!/^\d+$/.test(v)) throw new InvalidArgumentError("use a whole number, 0 or more.");
  return Number(v);
}

const SPECS: CommandSpec[] = [
  {
    name: "feature up",
    old: "up",
    group: "Features:",
    help: upHelp,
    load: () => import("./commands/up.js"),
    configure: (cmd) => {
      cmd
        .description("Detect services, allocate slot, generate config, start containers")
        .argument(
          "[feature]",
          "Feature name (arbitrary label for slot/proxy routing). " +
            "If omitted, read from FEATURE in the workspace root's .env file.",
        )
        .option(
          "-w, --workspace <path>",
          "Path to directory containing repo checkouts. Default: ~/workspace (override with paths.workspaces_root in ~/.werkmeister/config.yaml).",
        )
        .option(
          "--dev",
          "Run the file watchers in cli/library/extension containers, which otherwise idle.",
        )
        .option(
          "--service <name>",
          "Start only this service and wait for it, the way the PR gate does — including one " +
            "behind the on-demand profile. `feature stop` stops it.",
          // SW-1252: a repeat used to replace the earlier value, so only the last one started.
          (v: string, prev?: string) => {
            if (prev !== undefined)
              throw new InvalidArgumentError(
                "--service takes one service; run one `werkmeister feature up --service <name>` per service.",
              );
            return v;
          },
        );
    },
    namespace: ([feature], o) => ({
      feature: feature ?? null,
      workspace: o.workspace ?? null,
      dev: o.dev ?? false,
      ...(o.service ? { service: o.service } : {}),
    }),
  },
  {
    name: "feature down",
    old: "down",
    group: "Features:",
    help: downHelp,
    load: () => import("./commands/down.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Stop containers, release slot, update proxy (`infra <verb>` for shared infra)",
        )
        .argument(
          "[feature]",
          "Feature name or 'infra'. If omitted, read from FEATURE in a .env file.",
        )
        .option("-v, --volumes", "Also remove Docker volumes (node_modules, caches)")
        .option(
          "--all-features",
          "Stop and clean up all active features (ignores <feature> argument)",
        );
    },
    namespace: ([feature], o) => ({
      feature: feature ?? null,
      volumes: Boolean(o.volumes),
      all_features: Boolean(o.allFeatures),
    }),
  },
  {
    name: "infra intercept",
    old: "intercept",
    group: "Services and infra:",
    help: interceptHelp,
    load: () => import("./commands/intercept.js"),
    configure: (cmd) => {
      cmd
        .description("Route header-scoped k8s dev traffic to a local service (Telepresence OSS).")
        .argument(
          "[feature]",
          "Feature name (defaults to FEATURE from the workspace root's .env file).",
        )
        .option(
          "-s, --service <name>",
          "Local service to intercept (must be in the workspace's SERVICES and running via `werkmeister feature up`).",
        )
        .option(
          "--leave",
          "End the intercept for -s (or all of this feature's intercepts without -s).",
        )
        .option("--status", "Show telepresence connection and intercept status.")
        .option(
          "--docker-daemon",
          "Run the telepresence daemon in a container (connect --docker) — " +
            "avoids the host TUN device, its sudo prompt, and VPN routing conflicts. " +
            "In exchange the host loses cluster DNS: nothing on your laptop resolves " +
            "<svc>.<ns> while connected this way.",
        )
        .option(
          "--workspace <path>",
          "Explicit workspace path (default: resolve from the feature name).",
        );
    },
    namespace: ([feature], o) => ({
      feature: feature ?? null,
      service: o.service ?? null,
      leave: Boolean(o.leave),
      status: Boolean(o.status),
      docker_daemon: Boolean(o.dockerDaemon),
      workspace: o.workspace ?? null,
    }),
  },
  {
    name: "feature restart",
    old: "restart",
    group: "Features:",
    help: restartHelp,
    load: () => import("./commands/restart.js"),
    configure: (cmd) => {
      cmd
        .description("Restart containers (`infra <verb>` for shared infra)")
        .argument(
          "[feature]",
          "Feature name or 'infra'. If omitted, read from FEATURE in a .env file.",
        );
    },
    namespace: ([feature]) => ({ feature: feature ?? null }),
  },
  {
    name: "feature pause",
    old: "pause",
    group: "Features:",
    help: pauseHelp,
    load: () => import("./commands/pause.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Freeze a workspace's running containers and hold its Claude session until resume",
        )
        .argument("[feature]", "Feature name. If omitted, read from FEATURE in a .env file.");
    },
    namespace: ([feature]) => ({ feature: feature ?? null }),
  },
  {
    name: "feature resume",
    old: "resume",
    group: "Features:",
    help: resumeHelp,
    load: () => import("./commands/resume.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Thaw exactly the containers pause froze, release the session, and tell it to continue",
        )
        .argument("[feature]", "Feature name. If omitted, read from FEATURE in a .env file.");
    },
    namespace: ([feature]) => ({ feature: feature ?? null }),
  },
  {
    name: "stop",
    deprecated: (a) =>
      a.if_idle
        ? "internal session-end"
        : a.idle
          ? "internal reap <minutes>"
          : a.feature === "infra"
            ? "infra stop"
            : "feature stop",
    group: "Features:",
    help: stopHelp,
    load: () => import("./commands/stop.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Stop containers without removing them or releasing the slot (`infra <verb>` for shared infra)",
        )
        .argument(
          "[feature]",
          "Feature name or 'infra'. If omitted, read from FEATURE in a .env file.",
        )
        .option(
          "--if-idle",
          "SessionEnd hook mode: stop the workspace's own feature unless another Claude " +
            "session is open there; silent, always exits 0, never stops infra",
        )
        .option(
          "--idle <minutes>",
          "Stop every workspace's feature containers nothing has used for <minutes> (a busy or " +
            "recently active session, a gate exec or a fresh start all count as use); with " +
            "[feature], only that one",
        )
        // Internal: the child --if-idle spawns, which hands the stop to the host daemon (SW-184).
        .addOption(new Option("--via-daemon").hideHelp());
    },
    namespace: ([feature], o) => ({
      feature: feature ?? null,
      if_idle: Boolean(o.ifIdle),
      idle: o.idle ?? null,
      via_daemon: Boolean(o.viaDaemon),
    }),
  },
  {
    name: "status",
    deprecated: (a) => (a.k8s ? "infra status" : "feature status"),
    group: "Features:",
    help: statusHelp,
    load: () => import("./commands/status.js"),
    configure: (cmd) => {
      cmd
        .description("Show all features, services, resource usage")
        .option("-v, --verbose", "Show individual container details")
        .option(
          "--k8s",
          "Show k8s port-forward health only (replaces standalone k8s-status command)",
        )
        .option(
          "--intercepts",
          "Show Telepresence intercept state only (per feature service; cheap — skips the container and k8s probes, after one Docker engine ping).",
        )
        .option("--json", "Output structured JSON (useful for agent-driven diagnosis)");
    },
    namespace: (_a, o) => ({
      verbose: Boolean(o.verbose),
      k8s: Boolean(o.k8s),
      intercepts: Boolean(o.intercepts),
      json: Boolean(o.json),
    }),
  },
  {
    name: "machine detect",
    old: "detect",
    group: "Machine:",
    help: detectHelp,
    load: () => import("./commands/detect.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Generate <repo>/.werkmeister/services.yaml from the repo's package manifests, " +
            "Dockerfiles, compose, Helm and k8s files (re-runs only add what is missing)",
        )
        .argument(
          "[repo]",
          "Repo directory (default: the git repo containing the current directory)",
        )
        .option("--dry-run", "Show the report and the proposed YAML; write nothing")
        .option("-y, --yes", "Write without asking")
        .option(
          "--assist",
          "Ask the machine's default harness (Claude unless set) to resolve the fields the scan had to guess",
        )
        .option("--no-assist", "Never ask it");
    },
    namespace: ([repo], o) => ({
      repo: repo ?? null,
      dryRun: Boolean(o.dryRun),
      yes: Boolean(o.yes),
      assist: o.assist,
    }),
  },
  {
    name: "feature services",
    old: "services",
    group: "Features:",
    help: servicesHelp,
    load: () => import("./commands/services.js"),
    configure: (cmd) => {
      cmd
        .description("List services and their endpoints for a feature")
        .argument("<feature>", "Feature name");
    },
    namespace: ([feature]) => ({ feature }),
  },
  {
    name: "feature logs",
    old: "logs",
    group: "Features:",
    help: logsHelp,
    load: () => import("./commands/logs.js"),
    configure: (cmd) => {
      cmd
        .description("Tail a feature's container logs")
        .argument("<feature>", "Feature name")
        .argument("[service]", "Specific service to tail (optional)");
    },
    namespace: ([feature, service]) => ({ feature, service: service ?? null }),
  },
  {
    name: "feature drop",
    old: "remove",
    group: "Features:",
    help: removeHelp,
    load: () => import("./commands/remove.js"),
    configure: (cmd) => {
      cmd
        .description("Stop a local service, fall back to k8s")
        .argument("<feature>", "Feature name")
        .argument("<service>", "Service name to remove");
    },
    namespace: ([feature, service]) => ({ feature, service }),
  },
  {
    name: "feature test",
    old: "test",
    group: "Features:",
    help: testHelp,
    load: () => import("./commands/test.js"),
    configure: (cmd) => {
      cmd
        .description("Run Playwright tests against a feature's stack")
        .argument("<feature>", "Feature name")
        .argument("[extra...]", "Additional arguments to pass to Playwright")
        .option(
          "--scaffold",
          "Don't run: write playwright.config.ts + <feature>.spec.ts into the workspace " +
            "(if missing) and install the pinned @playwright/test",
        )
        .option("-w, --workspace <path>", "--scaffold: workspace directory (default: from cwd)")
        .option(
          "--base-url <url>",
          "--scaffold: ingress URL to target (default: the first feature_router service)",
        );
    },
    namespace: ([feature, extra], o) => ({
      feature,
      extra: extra ?? [],
      scaffold: o.scaffold ?? false,
      workspace: o.workspace ?? null,
      base_url: o.baseUrl ?? null,
    }),
  },
  {
    name: "workspace prompt",
    old: "starting-prompt",
    group: "Workspaces:",
    help: startingPromptHelp,
    load: (a) =>
      a.args ? import("./commands/start_args.js") : import("./commands/starting_prompt.js"),
    configure: (cmd) => {
      cmd
        .description("Print the enclosing workspace's starting_prompt from workspace.yml")
        .option("--start <dir>", "Directory to search up from (default: cwd)")
        .option(
          "--args",
          "Print the start_session arguments (title, model, prompt, background) as JSON instead",
        );
    },
    namespace: (_args, o) => ({ start: o.start ?? null, ...(o.args ? { args: true } : {}) }),
  },
  {
    name: "start-args",
    deprecated: () => "workspace prompt --args",
    group: "Internal:",
    help: startArgsHelp,
    load: () => import("./commands/start_args.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Print the start_session arguments (title, model, prompt, background) for the enclosing workspace, as JSON",
        )
        .option("--start <dir>", "Directory to search up from (default: cwd)");
    },
    namespace: (_args, o) => ({ start: o.start ?? null }),
  },
  {
    name: "internal wait-load",
    old: "wait-load",
    group: "Internal:",
    help: waitLoadHelp,
    load: () => import("./commands/wait_load.js"),
    configure: (cmd) => {
      cmd.description(
        "Wait, up to 90 s, while host load is above budget.host_load or free memory under budget.free_memory; with-temp-home runs it first",
      );
    },
    namespace: () => ({}),
  },
  {
    name: "feature open",
    old: "open",
    group: "Features:",
    help: openHelp,
    load: () => import("./commands/open.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Open a feature-tagged Chrome window with the X-Feature cookie set (no Playwright)",
        )
        .argument(
          "[feature]",
          "Feature name -> sets X-Feature=<feature>. If omitted, read from FEATURE in a .env file.",
        )
        .option(
          "--url <url>",
          "Full start URL (overrides --path). Default: the homepage of this workspace's first routed service.",
        )
        .option(
          "--path <path>",
          "Path appended to the host of this workspace's first routed service " +
            "(default: test_path from .werkmeister/workspace.yml, else TEST_PATH from .env, else '/').",
        )
        .option("--size <W,H>", "Window size WIDTH,HEIGHT (default: 1440,900).", "1440,900")
        .option("--position <X,Y>", "Window position X,Y (default: staggered by feature name).");
    },
    namespace: ([feature], o) => ({
      feature: feature ?? null,
      url: o.url ?? null,
      path: o.path ?? null,
      size: o.size,
      position: o.position ?? null,
    }),
  },
  {
    name: "infra connect",
    old: "connect",
    group: "Services and infra:",
    help: connectHelp,
    load: () => import("./commands/connect.js"),
    configure: (cmd) => {
      cmd
        .description("Start all shared infrastructure (local + k8s port-forwards)")
        .option(
          "--k8s",
          "Start/restart k8s port-forwards container only (replaces standalone k8s-connect command)",
        )
        .addOption(
          new Option(
            "--dry-run",
            "Print each shared container's environment and mounts, secret values masked; start and change nothing",
          ).conflicts("k8s"),
        );
    },
    namespace: (_a, o) => ({ k8s: Boolean(o.k8s), dryRun: Boolean(o.dryRun) }),
  },
  {
    name: "infra proxy-reload",
    old: "proxy-reload",
    group: "Services and infra:",
    help: proxyReloadHelp,
    load: () => import("./commands/proxy_reload.js"),
    configure: (cmd) => {
      cmd.description("Regenerate Caddyfile and reload Caddy");
    },
    namespace: () => ({}),
  },
  {
    name: "machine clean",
    old: "clean",
    group: "Machine:",
    help: cleanHelp,
    load: () => import("./commands/clean.js"),
    configure: (cmd) => {
      cmd
        .description("Remove orphaned volumes and generated files from stopped features")
        .option(
          "--all",
          "Also clean volumes for currently active features (implies werkmeister down for each)",
        )
        .option("--dry-run", "Show what would be cleaned without actually removing anything");
    },
    namespace: (_a, o) => ({ all: Boolean(o.all), dry_run: Boolean(o.dryRun) }),
  },
  {
    name: "machine tokens",
    group: "Machine:",
    help: tokensHelp,
    load: () => import("./commands/tokens.js"),
    configure: (cmd) => {
      cmd
        .description("List daemon tokens with no workspace; --remove deletes them")
        .option("--remove", "Delete the stale tokens (default: list only)");
    },
    namespace: (_a, o) => ({ remove: Boolean(o.remove) }),
  },
  {
    name: "machine ingest-login",
    group: "Machine:",
    help: ingestLoginHelp,
    load: () => import("./commands/ingest_login.js"),
    configure: (cmd) => {
      cmd
        .description("Sign this machine in to a shared github-ingest stack (GitHub device flow)")
        .option("--broker-url <url>", "The stack's broker URL (https), saved to config.yaml")
        .option("--client-id <id>", "The GitHub App's client ID, saved to config.yaml");
    },
    namespace: (_a, o) => ({ broker_url: o.brokerUrl ?? null, client_id: o.clientId ?? null }),
  },
  {
    name: "machine stats",
    old: "stats",
    group: "Machine:",
    help: statsHelp,
    load: () => import("./commands/stats.js"),
    configure: (cmd) => {
      cmd
        .description("Show Docker container resource usage (CPU, memory)")
        .option(
          "--collect <MINUTES>",
          "Collect stats over N minutes (default: snapshot only)",
          (v) => Number.parseInt(v, 10),
          0,
        )
        .option(
          "-i, --interval <SECS>",
          "Sampling interval in seconds (default: 10)",
          (v) => Number.parseInt(v, 10),
          10,
        )
        .option("--save", "Save results to stats/ directory");
    },
    namespace: (_a, o) => ({ collect: o.collect, interval: o.interval, save: Boolean(o.save) }),
  },
  {
    name: "machine optimize",
    old: "optimize",
    group: "Machine:",
    help: optimizeHelp,
    load: () => import("./commands/optimize.js"),
    configure: (cmd) => {
      cmd
        .description("Analyze resource usage vs configured limits, recommend changes")
        .option(
          "--collect <MINUTES>",
          "Collect stats over N minutes before analyzing (default: quick snapshot)",
          (v) => Number.parseInt(v, 10),
          0,
        )
        .option(
          "-i, --interval <SECS>",
          "Sampling interval in seconds (default: 10)",
          (v) => Number.parseInt(v, 10),
          10,
        );
    },
    namespace: (_a, o) => ({ collect: o.collect, interval: o.interval }),
  },
  {
    name: "skills",
    group: "Agent context:",
    help: skillsHelp,
    load: () => import("./commands/skills.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Workspace w9r-* skill projection: verify freshness against the " +
            "werkmeister repo (check) or rewrite it (sync)",
        )
        .addArgument(
          new Argument(
            "<action>",
            "check: exit 1 if the workspace's .claude/skills/w9r-* lag the repo; sync: refresh them",
          ).choices(["check", "sync"]),
        );
    },
    namespace: ([action]) => ({ action }),
  },
  {
    name: "standards",
    group: "Agent context:",
    help: standardsHelp,
    load: () => import("./commands/standards.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Validate the configured standards tree (structural regression gate), match paths against it, and change it by PR",
        )
        .addArgument(
          new Argument(
            "<action>",
            "check: exit 1 if any standard module is structurally malformed; " +
              "match: print the configured standards and which applies_to globs each file matches, as JSON; " +
              "edit: open this workspace's own worktree of the standards repo and print its path; " +
              "pr: commit that edit, open its PR and remove the worktree",
          ).choices(["check", "match", "edit", "pr"]),
        )
        .argument(
          "[files...]",
          "match: repo-relative paths to test against each standard's applies_to globs",
        )
        .option(
          "--tree <dir>",
          "standards tree to check or match (default: the configured one); check then doesn't check the repos' own trees",
        )
        .option("--repo <checkout>", "match: also load <checkout>/.werkmeister/standards/")
        .option("--title <title>", "pr: the commit's title, and the PR's when it is new")
        .option("--body <text>", "pr: the new PR's description");
    },
    namespace: ([action, files], o) => ({
      action,
      files: files ?? [],
      tree: o.tree,
      repo: o.repo,
      title: o.title,
      body: o.body,
    }),
  },
  {
    name: "hooks",
    deprecated: (a) => `internal ${a.action}`,
    group: "Internal:",
    help: hooksHelp,
    load: () => import("./commands/hooks.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Claude Code hook entrypoints: the standards gate, the PR guard and the agent state",
        )
        .addArgument(
          new Argument(
            "<action>",
            "gate: deny or allow an Edit/Write per the standards gate; pr-guard: deny opening a PR except via `werkmeister pr open`, shell edits of code, and a `docker run` with the Docker socket; " +
              "agent-state: record working / needs-you / done for the workspace pane and dashboard",
          ).choices(["gate", "pr-guard", "agent-state"]),
        );
    },
    namespace: ([action]) => ({ action }),
  },
  {
    name: "notes",
    group: "Agent context:",
    help: notesHelp,
    load: () => import("./commands/notes.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Workspace notes (.werkmeister/notes/). `context` prints the latest " +
            "handoff + open decisions for session-start injection (hook target); " +
            "`graduate` scaffolds an open decision note into the standards tree.",
        )
        .addArgument(
          new Argument(
            "<action>",
            "context: print notes context for the enclosing workspace (silent if none); " +
              "graduate: scaffold an open decision note into the standards tree",
          ).choices(["context", "graduate"]),
        )
        .argument("[note_num]", "graduate: note number to graduate (omit to pick interactively)")
        .option(
          "--domain <domain>",
          "graduate: target <domain> in the standards tree (omit to infer from refs, or prompt)",
        )
        .addOption(
          new Option(
            "--kind <kind>",
            "graduate: content kind to scaffold (omit to prompt)",
          ).choices(["rule", "example", "anti-pattern"]),
        )
        .option("--slug <slug>", "graduate: override the derived reference-file slug");
    },
    namespace: ([action, noteNum], o) => ({
      action,
      note_num: noteNum == null ? null : Number.parseInt(noteNum as string, 10),
      domain: o.domain ?? null,
      kind: o.kind ?? null,
      slug: o.slug ?? null,
    }),
  },
  {
    name: "workspace new",
    group: "Workspaces:",
    help: workspaceHelp,
    load: () => import("./commands/workspace.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Create a new workspace under $WERKMEISTER_WORKSPACES_ROOT (git worktrees " +
            "on a <user>/<workspace> branch) and run init-workspace inside it.",
        )
        .argument(
          "[feature]",
          "Feature name (lower-cased). Combined with --issue-id to form the " +
            "workspace dir name, e.g. an issue + feature -> <issue-slug>-feature. " +
            "If omitted, resolved from ./.werkmeister/workspace.yml, then interactively (TTY).",
        )
        .option(
          "--issue-id <ref>",
          "Issue ID in the project's issue tracker (see `werkmeister project list`). Its slug is " +
            "prefixed to the workspace dir name; passed through to init-workspace.",
        )
        .option(
          "--project <name>",
          "The project (projects: in ~/.werkmeister/config.yaml) whose tracker holds the issue. " +
            "Default: the one whose scope holds --issue-id, else the default project.",
        )
        .option(
          "-s, --services <list>",
          "Comma-separated services to run locally. Their owning repos are " +
            "added as worktrees, and the list is passed through to init-workspace.",
        )
        .option(
          "-r, --repos <list>",
          "Comma-separated repos to create worktrees for (union with the " +
            "repos derived from --services). Interactive multi-select if neither " +
            "--repos nor --services is given.",
        )
        .option(
          "--labels <list>",
          "Comma-separated free-form tags for filtering workspaces in the dashboard search; passed through to init-workspace.",
        )
        .option(
          "--group <keys>",
          "Comma-separated member issue keys of a grouped PR led by --issue-id (one PR, one " +
            "commit per ticket); passed through to init-workspace.",
        )
        .option(
          "-t, --task <title>",
          "Task title for the workspace AGENTS.md; passed through to init-workspace.",
        )
        .option(
          "--test-path <path>",
          "URL path for feature testing; passed through to init-workspace.",
        )
        .option(
          "--description <text>",
          "Free-form description for the AGENTS.md header; passed through to init-workspace.",
        )
        .option(
          "--starting-prompt <text>",
          "First instruction for the agent; passed through to init-workspace.",
        );
      addWorkspaceInitOptions(cmd);
      cmd
        .option(
          "--browser-form",
          "Collect inputs through the Werkmeister-branded browser form (the same " +
            "form the Desktop MCP App renders), pre-filled from every flag given, then create the workspace. Opens a " +
            "localhost page in the default browser and blocks until submit/cancel.",
        )
        .option(
          "--no-distill",
          "Store the issue but don't have a model rewrite it into description/starting_prompt.",
        )
        .option(
          "--open",
          "With --browser-form: launch VS Code on the new workspace after creating.",
        )
        .option(
          "--force",
          "Delete a <user>/<workspace> branch an earlier workspace of the same name left on " +
            "origin, instead of aborting (that branch's work is gone; see the abort message " +
            "for how to continue it instead).",
        );
    },
    namespace: ([feature], o) => ({
      feature: feature ?? null,
      issue_id: o.issueId ?? null,
      project: o.project ?? null,
      services: o.services ?? null,
      repos: o.repos ?? null,
      labels: o.labels ?? null,
      group: o.group ?? null,
      task: o.task ?? null,
      ...workspaceInitNamespace(o),
      browser_form: Boolean(o.browserForm),
      open_vscode: Boolean(o.open),
      no_distill: o.distill === false,
      force: Boolean(o.force),
    }),
  },
  {
    name: "workspace list",
    old: "list-workspaces",
    group: "Workspaces:",
    help: listWorkspacesHelp,
    load: () => import("./commands/list_workspaces.js"),
    configure: (cmd) => {
      cmd.description("List the workspaces under the workspaces root with their issue and labels");
    },
    namespace: () => ({}),
  },
  {
    name: "remove-workspace",
    deprecated: () => "workspace abandon <reason>",
    group: "Workspaces:",
    help: removeWorkspaceHelp,
    load: () => import("./commands/remove_workspace.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Deprecated: use `werkmeister workspace abandon <reason>`. Hand off (commit + push) and delete a workspace",
        )
        .argument("<name>", "Workspace directory name, as `werkmeister workspace list` reports it")
        .option("-y, --yes", "Skip the confirmation prompt")
        .option(
          "--abandon <reason>",
          "Remove despite unshipped work; records the reason in closeout.md and the PR files",
        );
    },
    namespace: ([name], o) => ({ name, yes: Boolean(o.yes), abandon: o.abandon ?? null }),
  },
  {
    name: "close-out",
    deprecated: (a) => (a.abandon ? "workspace abandon <reason>" : "workspace close"),
    group: "Workspaces:",
    help: closeOutHelp,
    load: () => import("./commands/close_out.js"),
    configure: (cmd) => {
      cmd
        .description(
          "End a workspace. After every PR shipped: close the issue, write closeout.md, remove the workspace, delete merged branches. " +
            "With --abandon: record the reason, push every branch and keep them, remove the workspace. " +
            "Refuses without postmortem.md (run the post-mortem first) unless --skip-postmortem gives a reason",
        )
        .argument("[name]", "Workspace directory name; defaults to the workspace you are in")
        .option("-y, --yes", "Skip the confirmation prompt")
        .option(
          "--abandon <reason>",
          "Close out without shipping; the reason goes in closeout.md and the PR files",
        )
        .option(
          "--skip-postmortem <reason>",
          "Close out without a post-mortem; the reason goes in closeout.md",
        )
        .option(
          "--no-pr <reason>",
          "Close out as done although there are no PR files: the work changed no repo (clean worktrees, no commits ahead). Needs postmortem.md; the reason goes in closeout.md and on the issue",
        );
    },
    namespace: ([name], o) => ({
      name: name ?? null,
      yes: Boolean(o.yes),
      abandon: o.abandon ?? null,
      skipPostmortem: o.skipPostmortem ?? null,
      // Commander reads `--no-pr <reason>` as `pr`: true by default, the reason when given.
      noPr: typeof o.pr === "string" ? o.pr : null,
    }),
  },
  {
    name: "workspace code",
    old: "code",
    group: "Workspaces:",
    help: codeHelp,
    load: () => import("./commands/code.js"),
    configure: (cmd) => {
      cmd
        .description("Open a workspace in VS Code")
        .argument(
          "[feature]",
          "Workspace name, as `werkmeister workspace list` reports it. If omitted, read from FEATURE in a .env file.",
        );
    },
    namespace: ([feature]) => ({ feature: feature ?? null }),
  },
  {
    name: "workflow export",
    group: "Agent context:",
    help: workflowExportHelp,
    load: () => import("./commands/workflow_export.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Write an ICM workspace's stages as a workflow folder (workflow.yaml + stages/)",
        )
        .argument("<workspace>", "Workspace name, or its path (`.` or anything with a /)")
        .requiredOption("--to <dir>", "A missing or empty folder to write the workflow into");
    },
    namespace: ([workspace], o) => ({ workspace, to: o.to }),
  },
  {
    name: "eval run",
    group: "Agent context:",
    help: evalHelp,
    load: () => import("./commands/eval.js"),
    configure: (cmd) => {
      const above0 = (v: string) => {
        const n = Number(v);
        if (!v.trim() || !Number.isFinite(n) || n <= 0)
          throw new InvalidArgumentError("use a number above 0.");
        return n;
      };
      const whole = (v: string) => {
        if (!/^[1-9]\d*$/.test(v)) throw new InvalidArgumentError("use a whole number from 1.");
        return Number(v);
      };
      // The defaults are werkmeister-eval's DEFAULTS, written out so --help doesn't load the harness;
      // eval.test.ts compares the two.
      cmd
        .description("Run a suite's tickets with a real agent and score each run; spends money")
        .argument("<suite>", "The suite's name: standard or replay")
        .requiredOption("--cap-usd <n>", "The most the whole run may spend, in US dollars", above0)
        .option("--harness <name>", "The agent to run: only claude (default: claude)")
        .option("--model <id>", "The agent's model (default: claude-sonnet-5-6)")
        .option("--context-strategy <id>", "The workspaces' strategy: icm or jit (default: icm)")
        .option("--repeats <n>", "Times to run each task (default: 1)", whole)
        .option("--task-usd <n>", "The most one task may spend (default: 4)", above0)
        .option("--timeout-min <n>", "Minutes before a task is stopped (default: 45)", above0)
        .option(
          "--new-session-at <stages>",
          "Start a new session at these ICM stage numbers, e.g. 2,4 (default: one session per task)",
          (v: string) => v.split(",").map((n) => whole(n.trim())),
        )
        .option(
          "--out <file>",
          "The results file to write (default: ~/.werkmeister/evals/<suite>-<time>.json)",
        );
    },
    namespace: ([suite], o) => ({
      action: "run",
      suite,
      cap_usd: o.capUsd,
      harness: o.harness,
      model: o.model,
      context_strategy: o.contextStrategy,
      repeats: o.repeats,
      task_usd: o.taskUsd,
      timeout_min: o.timeoutMin,
      new_session_at: o.newSessionAt,
      out: o.out,
    }),
  },
  {
    name: "eval compare",
    group: "Agent context:",
    help: "",
    load: () => import("./commands/eval.js"),
    configure: (cmd) => {
      cmd
        .description("Print what changed between two results files, per task and in total")
        .argument("<a>", "The results file to compare with")
        .argument("<b>", "The results file to compare");
    },
    namespace: ([a, b]) => ({ action: "compare", a, b }),
  },
  {
    name: "workspace serve",
    group: "Workspaces:",
    help: serveHelp,
    load: () => import("./commands/serve.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Serve a folder inside this workspace, or with --dashboard a seeded dashboard, on 127.0.0.1 for a browser check",
        )
        .argument("[dir]", "A folder inside the workspace, e.g. stages")
        .option(
          "--dashboard",
          "Serve this workspace's werkmeister worktree's built dashboard from a seeded temp HOME, host side effects stubbed; a watchdog tears it down within seconds even if serve is SIGKILLed",
        );
    },
    namespace: ([dir], o) => ({ dir, dashboard: o.dashboard }),
  },
  {
    name: "workspace context",
    group: "Workspaces:",
    help: workspaceContextHelp,
    load: () => import("./commands/workspace_context.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Print this workspace's context usage so far: each session's peak % of its window and its compactions",
        )
        .option("--json", "Print JSON");
    },
    namespace: (_, o) => ({ json: o.json }),
  },
  {
    name: "machine setup",
    old: "setup",
    group: "Machine:",
    help: setupHelp,
    load: () => import("./commands/setup.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Guided machine setup: walks through paths, ingress domains and the " +
            "~/.werkmeister service registry, then converges the plugins, the " +
            "workspace repo checkout, the TLS certificate and the optional " +
            "issue tracker, Telepresence and VS Code YAML-schema prerequisites",
        )
        .option(
          "--check",
          "Report prerequisite state without prompting or running any install/update commands",
        )
        .option("--yes", "Non-interactive: accept every default and skip optional installs");
    },
    namespace: (_a, o) => ({ check: Boolean(o.check), yes: Boolean(o.yes) }),
  },
  {
    name: "machine config",
    old: "config",
    group: "Machine:",
    help: configHelp,
    load: () => import("./commands/config.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Set up and maintain the machine-global werkmeister config " +
            "(~/.werkmeister/config.yaml — the single source of truth); regenerates " +
            "env.sh and wires up ~/.zshenv and the Desktop MCP config",
        )
        .option(
          "--write",
          "Write config.yaml (prompting on a TTY for unset values), regenerate env.sh, " +
            "and wire up ~/.zshenv and the Desktop MCP config. Without it (or a value " +
            "to set) the command only prints the config.",
        )
        .option(
          "--repos-root <path>",
          "Absolute path to the canonical source-repo clones (non-interactive set).",
        )
        .option(
          "--workspaces-root <path>",
          "Absolute path to the per-feature worktree workspaces (non-interactive set).",
        )
        .option("--show", "Print the resolved config and each value's origin (the default).")
        .option("--check", "Validate config + derived files; nonzero exit on drift.");
    },
    namespace: (_a, o) => ({
      write: Boolean(o.write),
      repos_root: o.reposRoot ?? null,
      workspaces_root: o.workspacesRoot ?? null,
      show: Boolean(o.show),
      check: Boolean(o.check),
    }),
  },
  {
    name: "cache",
    group: "Machine:",
    help: cacheHelp,
    load: () => import("./commands/cache.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Prune the shared build and package caches (`caches:` in the registry) by each one's age " +
            "or prune rule",
        )
        .argument("<action>", "prune — the only action")
        .argument("[name]", "One cache; every cache when omitted")
        .option("--reset", "Empty the cache(s) instead of applying the rule.")
        .option("--force", "Prune a cache even while a running container mounts it.")
        .option("--dry-run", "Report what would be deleted; change nothing.");
    },
    namespace: ([action, name], o) => ({
      action,
      name: name ?? null,
      reset: Boolean(o.reset),
      force: Boolean(o.force),
      dry_run: Boolean(o.dryRun),
    }),
  },
  {
    name: "registry",
    group: "Machine:",
    help: registryHelp,
    load: () => import("./commands/registry.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Regenerate ~/.werkmeister/services.yaml from every <repo>/.werkmeister/services.yaml " +
            "under paths.repos_root (merged under " +
            "~/.werkmeister/services.local.yaml)",
        )
        .argument("[action]", "sync — the default and only action")
        .option("--check", "Report drift without writing; nonzero exit when stale.")
        .option(
          "--from <worktree>",
          "Use this checkout's .werkmeister/services.yaml for its repo (needs --out).",
        )
        .option("--out <file>", "Write the registry here instead of ~/.werkmeister/services.yaml.");
    },
    namespace: ([action], o) => ({
      action: action ?? "sync",
      check: Boolean(o.check),
      from: o.from ?? null,
      out: o.out ?? null,
    }),
  },
  {
    name: "machine migrate",
    old: "migrate",
    group: "Machine:",
    help: migrateHelp,
    load: () => import("./commands/migrate.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Move ~/.sandbox to ~/.werkmeister and repoint everything that names it: config.yaml, " + // name-check: ignore
            "env.sh, the ~/.zshenv block, services.yaml, the pr-watch schedule and workspace " +
            "compose files; then rewrite workspace hooks, permission rules and with-temp-home, " +
            "secrets.env and Claude Desktop's args to the noun-group spellings. Safe to re-run; " +
            "refuses while affected containers are running.",
        )
        .option("--workspaces", "Also rename each workspace's .sandbox/ to .werkmeister/.") // name-check: ignore
        .option("--check", "Report what would change without writing.");
    },
    namespace: (_args, o) => ({ check: Boolean(o.check), workspaces: Boolean(o.workspaces) }),
  },
  {
    name: "workspace init",
    old: "init-workspace",
    group: "Workspaces:",
    help: initWorkspaceHelp,
    load: () => import("./commands/init_workspace.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Reconcile a workspace from .werkmeister/workspace.yml: create/remove " +
            "repo worktrees to match the `repos`/`services` fields, then (re)generate " +
            `AGENTS.md / CLAUDE.md / .env / ${COMPOSE_FILE}. Idempotent — edit workspace.yml and ` +
            "rerun. Inputs resolve as CLI flag > env (WERKMEISTER_*) > workspace.yml.",
        )
        .option(
          "-t, --task <title>",
          "Task description / title (env: WERKMEISTER_TASK; config: task).",
        )
        .option("--feature <name>", "Feature name for workspace slot routing (config: feature).")
        .option(
          "--services <list>",
          "Comma-separated list of local services (env: WERKMEISTER_SERVICES; config: services). " +
            "Their owning repos are added to the reconciled worktree set.",
        )
        .option(
          "-r, --repos <list>",
          "Comma-separated repos to keep as git worktrees (union with the repos " +
            "owning --services). Persisted to workspace.yml; the worktree set is reconciled " +
            "to match on every run (env: WERKMEISTER_REPOS; config: repos).",
        )
        .option(
          "--force",
          "When reconciling, delete repo worktrees dropped from workspace.yml even if " +
            "they have uncommitted changes, and delete a <user>/<workspace> branch an earlier " +
            "workspace left on origin instead of aborting (default: abort without changes).",
        )
        .option(
          "--no-build",
          "Write compose.yml and the context files but skip the image build " +
            "(`docker compose up --build --no-start`), so no docker call is made.",
        )
        .option(
          "--issue-id <ref>",
          "Issue ID in the project's issue tracker (see `werkmeister project list`) " +
            "(env: WERKMEISTER_ISSUE_ID; config: issue_id).",
        )
        .option(
          "--project <name>",
          "The project (projects: in ~/.werkmeister/config.yaml) whose tracker holds the issue " +
            "(env: WERKMEISTER_PROJECT; config: project).",
        )
        .option(
          "--labels <list>",
          "Comma-separated free-form tags for filtering workspaces in the " +
            "dashboard search (env: WERKMEISTER_LABELS; config: labels).",
        )
        .option(
          "--group <keys>",
          "Comma-separated member issue keys of a grouped PR led by issue_id: one PR, one " +
            "commit per ticket (env: WERKMEISTER_GROUP; config: group).",
        )
        .option(
          "--test-path <path>",
          "URL path for feature testing (env: WERKMEISTER_TEST_PATH; config: test_path).",
        )
        .option(
          "--description <text>",
          "Free-form description for the AGENTS.md header (env: WERKMEISTER_DESCRIPTION; config: description).",
        )
        .option(
          "--starting-prompt <text>",
          "First instruction for the agent; persisted to .werkmeister/workspace.yml " +
            "(env: WERKMEISTER_STARTING_PROMPT; config: starting_prompt).",
        );
      addWorkspaceInitOptions(cmd);
      cmd
        .option(
          "--config <path>",
          "Path to a YAML config file (JSONC/JSON also accepted). Defaults " +
            "to <workspace>/.werkmeister/workspace.yml; legacy workspace.yaml / " +
            "workspace.jsonc / workspace.json are migrated on next write (env: " +
            "WERKMEISTER_WORKSPACE_CONFIG).",
        )
        .option(
          "--prune-context",
          "After a context_strategy change, delete the previous strategy's files that git " +
            "tracks unmodified (anything else is kept and reported).",
        )
        .option(
          "--refresh-issue",
          "Re-fetch the workspace's issue into .werkmeister/issue.md (BRIEF.md is not rewritten, except an untouched placeholder brief).",
        );
    },
    namespace: (_a, o) => ({
      task: o.task ?? null,
      feature: o.feature ?? null,
      services: o.services ?? null,
      repos: o.repos ?? null,
      force: Boolean(o.force),
      issue_id: o.issueId ?? null,
      project: o.project ?? null,
      labels: o.labels ?? null,
      group: o.group ?? null,
      ...workspaceInitNamespace(o),
      config_file: o.config ?? null,
      prune_context: Boolean(o.pruneContext),
      refresh_issue: Boolean(o.refreshIssue),
      build: o.build !== false,
    }),
  },
  {
    name: "budget status",
    group: "Machine:",
    help: "",
    load: () => import("./commands/budget.js"),
    configure: (cmd) => {
      cmd
        .description("Show the budget, the slots held and the features Waiting for room")
        .option("--json", "Print JSON");
    },
    namespace: (_a, o) => ({ json: Boolean(o.json) }),
  },
  {
    name: "budget fits",
    group: "Machine:",
    help: "",
    load: () => import("./commands/budget_fits.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Exit 0 when a workspace's feature up would be admitted now with nobody queued, and reserve its room",
        )
        .argument("<workspace>", "Workspace path or feature name")
        .option(
          "--sessions <n>",
          "Check against this many sessions instead of budget.sessions; 0 is no limit",
          wholeNumber,
        )
        .option("--wait", "Re-check every 30 s until it fits")
        .option("--json", "Print JSON");
    },
    namespace: ([workspace], o) => ({
      workspace,
      sessions: o.sessions,
      wait: Boolean(o.wait),
      json: Boolean(o.json),
    }),
  },
  {
    name: "budget starts",
    group: "Machine:",
    help: "",
    load: () => import("./commands/budget_starts.js"),
    configure: (cmd) => {
      cmd
        .description("Change the list of wave sessions the daemon opens as room comes free")
        .addArgument(
          new Argument("<action>", "What to do with the list").choices([
            "add",
            "remove",
            "pause",
            "resume",
            "clear",
          ]),
        )
        .argument("[workspaces...]", "Workspace paths or folder names, in start order")
        .option(
          "--cap <n>",
          "With add: start these only under this many sessions instead of budget.sessions; 0 is no limit",
          wholeNumber,
        );
    },
    namespace: ([action, workspaces], o) => ({ action, workspaces, cap: o.cap ?? null }),
  },
  {
    name: "metrics rebuild",
    group: "Machine:",
    help: metricsHelp,
    load: () => import("./commands/metrics.js"),
    configure: (cmd) => {
      cmd.description(
        "Backfill the metrics event log from record branches, GitHub and transcripts",
      );
    },
    namespace: () => ({}),
  },
  ...(
    [
      [
        "status",
        "Say whether the daemon is serving and its launchd agent or systemd unit is current",
      ],
      ["install", "Install or refresh the launchd agent (macOS) or systemd user unit (Linux)"],
      [
        "uninstall",
        "Remove the launchd agent or systemd unit; `infra connect` starts the daemon again",
      ],
      ["restart", "Restart the daemon, through launchd or systemd when one owns it"],
      [
        "ahp-url",
        "Print the address that lets VS Code's Agents window follow the relayed sessions, read-only",
      ],
    ] as const
  ).map(
    ([action, description]): CommandSpec => ({
      name: `daemon ${action}`,
      group: "Machine:",
      help: "",
      load: () => import("./commands/daemon.js"),
      configure: (cmd) => {
        cmd.description(description);
        if (action === "status") cmd.option("--json", "Print JSON");
        if (action === "ahp-url")
          cmd.option("--new-token", "Replace the token; clients using the old one are cut off");
      },
      namespace: (_a, o) => ({
        action,
        json: Boolean(o.json),
        new_token: Boolean(o.newToken),
      }),
    }),
  ),
  // SW-186 split these out of `stop`, `status` and `close-out`, whose specs above stay whole (deprecated).
  {
    name: "feature stop",
    group: "Features:",
    help: stopHelp,
    load: () => import("./commands/stop.js"),
    configure: (cmd) => {
      cmd
        .description("Stop containers without removing them or releasing the slot")
        .argument("[feature]", "Feature name. If omitted, read from FEATURE in a .env file.")
        // Internal: the child `internal session-end` spawns, which hands the stop to the host daemon (SW-184).
        .addOption(new Option("--via-daemon").hideHelp());
    },
    namespace: ([feature], o) => ({
      feature: feature ?? null,
      if_idle: false,
      idle: null,
      via_daemon: Boolean(o.viaDaemon),
    }),
  },
  {
    name: "feature status",
    group: "Features:",
    help: statusHelp,
    load: () => import("./commands/status.js"),
    configure: (cmd) => {
      cmd
        .description("Show all features, services, resource usage")
        .option("-v, --verbose", "Show individual container details")
        .option(
          "--intercepts",
          "Show Telepresence intercept state only (per feature service; cheap — skips the container and k8s probes, after one Docker engine ping).",
        )
        .option("--json", "Output structured JSON (useful for agent-driven diagnosis)");
    },
    namespace: (_a, o) => ({
      verbose: Boolean(o.verbose),
      k8s: false,
      intercepts: Boolean(o.intercepts),
      json: Boolean(o.json),
    }),
  },
  ...(["up", "down", "restart", "stop"] as const).map(
    (verb): CommandSpec => ({
      name: `infra ${verb}`,
      group: "Services and infra:",
      help: "",
      load: {
        up: () => import("./commands/up.js"),
        down: () => import("./commands/down.js"),
        restart: () => import("./commands/restart.js"),
        stop: () => import("./commands/stop.js"),
      }[verb],
      configure: (cmd) => {
        cmd.description(
          `${verb[0].toUpperCase()}${verb.slice(1)} the shared infrastructure (Caddy, k8s port-forwards)`,
        );
        if (verb === "down") cmd.option("-v, --volumes", "Also remove Docker volumes");
      },
      // The namespace `<verb> infra` produced before SW-186.
      namespace: (_a, o) =>
        ({
          up: { feature: "infra", workspace: null, dev: false },
          down: { feature: "infra", volumes: Boolean(o.volumes), all_features: false },
          restart: { feature: "infra" },
          stop: { feature: "infra", if_idle: false, idle: null, via_daemon: false },
        })[verb],
    }),
  ),
  {
    name: "infra status",
    group: "Services and infra:",
    help: "",
    load: () => import("./commands/status.js"),
    configure: (cmd) => {
      cmd
        .description("Show k8s port-forward health")
        .option("--json", "Output structured JSON (useful for agent-driven diagnosis)");
    },
    namespace: (_a, o) => ({ verbose: false, k8s: true, intercepts: false, json: Boolean(o.json) }),
  },
  {
    name: "workspace close",
    group: "Workspaces:",
    help: closeOutHelp,
    load: () => import("./commands/close_out.js"),
    configure: (cmd) => {
      cmd
        .description(
          "End a workspace after every PR shipped: close the issue, write closeout.md, remove the workspace, " +
            "delete merged branches. Refuses without postmortem.md (run the post-mortem first) unless " +
            "--skip-postmortem gives a reason",
        )
        .argument("[name]", "Workspace directory name; defaults to the workspace you are in")
        .option("-y, --yes", "Skip the confirmation prompt")
        .option(
          "--skip-postmortem <reason>",
          "Close out without a post-mortem; the reason goes in closeout.md",
        )
        .option(
          "--no-pr <reason>",
          "Close out as done although there are no PR files: the work changed no repo (clean worktrees, no commits ahead). Needs postmortem.md; the reason goes in closeout.md and on the issue",
        );
    },
    namespace: ([name], o) => ({
      name: name ?? null,
      yes: Boolean(o.yes),
      abandon: null,
      skipPostmortem: o.skipPostmortem ?? null,
      // Commander reads `--no-pr <reason>` as `pr`: true by default, the reason when given.
      noPr: typeof o.pr === "string" ? o.pr : null,
    }),
  },
  {
    name: "workspace abandon",
    group: "Workspaces:",
    help: abandonHelp,
    load: () => import("./commands/close_out.js"),
    configure: (cmd) => {
      cmd
        .description(
          "End a workspace without shipping: record the reason in closeout.md and the PR files, " +
            "move the issue to Done with the reason, push every branch and keep them, remove the workspace",
        )
        .argument("<reason>", "Why the work is abandoned")
        .argument("[name]", "Workspace directory name; defaults to the workspace you are in")
        .option("-y, --yes", "Skip the confirmation prompt")
        .option(
          "--skip-postmortem <reason>",
          "Close out without a post-mortem; the reason goes in closeout.md",
        )
        .option(
          "--keep-open",
          "Put the issue back as To Do instead of Done (park it, retry later)",
        );
    },
    namespace: ([reason, name], o) => ({
      name: name ?? null,
      yes: Boolean(o.yes),
      abandon: reason,
      keepOpen: Boolean(o.keepOpen),
      skipPostmortem: o.skipPostmortem ?? null,
      noPr: null,
    }),
  },
  ...(
    [
      ["gate", "Deny or allow an Edit/Write per the standards gate"],
      [
        "pr-guard",
        "Deny opening a PR except via `werkmeister pr open`, shell edits of code, and a `docker run` with the Docker socket",
      ],
      ["agent-state", "Record working / needs-you / done for the workspace pane and dashboard"],
    ] as const
  ).map(
    ([action, description]): CommandSpec => ({
      name: `internal ${action}`,
      group: "Internal:",
      help: action === "gate" ? hooksHelp : "",
      load: () => import("./commands/hooks.js"),
      configure: (cmd) => {
        cmd.description(`Claude Code hook: ${description}`);
      },
      namespace: () => ({ action }),
    }),
  ),
  {
    name: "internal session-end",
    group: "Internal:",
    help: "",
    load: () => import("./commands/stop.js"),
    configure: (cmd) => {
      cmd
        .description(
          "SessionEnd hook: stop the workspace's own feature unless another Claude session is " +
            "open there; silent, always exits 0, never stops infra",
        )
        // The child session-end spawns, which hands the stop to the host daemon (SW-184).
        .addOption(new Option("--via-daemon").hideHelp());
    },
    namespace: (_a, o) => ({
      feature: null,
      if_idle: true,
      idle: null,
      via_daemon: Boolean(o.viaDaemon),
    }),
  },
  {
    name: "internal session-live",
    group: "Internal:",
    help: "",
    load: () => import("./commands/session_live.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Exit 0 and name the holder when a workspace already has a live Claude session, with or " +
            "without --remote-control; else exit 3. Kept for the start-rest.sh of older werkmeister plugins",
        )
        .argument("<dir>", "The workspace folder");
    },
    namespace: ([dir]) => ({ dir }),
  },
  {
    name: "internal reap",
    group: "Internal:",
    help: "",
    load: () => import("./commands/stop.js"),
    configure: (cmd) => {
      cmd
        .description(
          "Stop every workspace's feature containers nothing has used for <minutes> (a busy or " +
            "recently active session, a gate exec or a fresh start all count as use)",
        )
        .argument("<minutes>", "Idle minutes before a feature is stopped")
        .argument("[feature]", "Only this feature");
    },
    namespace: ([minutes, feature]) => ({
      feature: feature ?? null,
      if_idle: false,
      idle: minutes,
      via_daemon: false,
    }),
  },
  ...(
    [
      [
        "gate",
        "Run the pre-PR gate",
        ["[repo]"],
        ["wait", "tests", "revert-only", "detach", "json"],
      ],
      ["open", "Gate, push and open each approved PR file", ["[repo]"], ["wait", "detach", "json"]],
      [
        "push",
        "Force-push an open PR's rebased branch with a lease (rule 5); refuses anything but this workspace's own clean branch",
        ["[repo]"],
        ["json"],
      ],
      [
        "autosquash",
        "Fold each fixup! commit into its ticket's commit on this workspace's own clean branch",
        ["[repo]"],
        ["json"],
      ],
      [
        "rebase",
        "Rebase this workspace's own clean branch onto origin/<base>, regenerating generated files at each commit",
        ["[repo]"],
        ["autosquash", "json"],
      ],
      [
        "thread",
        "Reply to a review thread on this workspace's open PR and resolve it, or leave it open for the person",
        ["[repo]", "[thread]"],
        ["verdict", "json"],
      ],
      [
        "hold",
        "Show that this workspace's open PR is not ready to merge while you fix something, or lift that",
        ["[repo]", "[reason]"],
        ["done", "json"],
      ],
      ["status", "Record merged, shipped or closed for each PR file", ["[repo]"], ["json"]],
      ["adopt", "Record a PR opened outside the workspace", ["[pr]", "[repo]"], ["no-pr", "json"]],
      [
        "watch",
        "Resume each opening session once its PR merges, ships or closes (any workspace)",
        [],
        ["install", "json"],
      ],
      [
        "new",
        "Start a follow-up PR file and branch for a worktree whose PRs have merged",
        // Optional to commander: pr.ts prints the usage when it is missing.
        ["[worktree]"],
        ["slug", "json"],
      ],
    ] as const
  ).map(
    ([action, description, positionals, flags]): CommandSpec => ({
      name: `pr ${action}`,
      group: "PRs and issues:",
      help: "",
      load: () => import("./commands/pr.js"),
      configure: (cmd) => {
        cmd.description(description);
        const argHelp: Record<string, string> = {
          "[repo]":
            "Only this code worktree's PR files, or one PR file by its name (`werkmeister-why-page`)",
          "[pr]": "The PR number or URL",
          "[worktree]": "The code worktree the follow-up is for",
          "[thread]": "The review thread's id (PRRT_…), as pr watch's wake message lists it",
          "[reason]": "What you are fixing, shown on the PR; required unless --done",
        };
        for (const p of positionals) cmd.argument(p, argHelp[p]);
        const has = (f: string) => (flags as readonly string[]).includes(f);
        if (has("slug"))
          cmd.option("--slug <slug>", "The follow-up's name, in its PR file and branch");
        if (has("verdict")) {
          const verdicts = ["fixed", "declined", "outdated", "ask"];
          const one = (flag: string, arg: string, help: string) =>
            cmd.addOption(
              new Option(`--${flag} <${arg}>`, help).conflicts(verdicts.filter((v) => v !== flag)),
            );
          one("fixed", "sha", "Reply with the pushed commit that fixed it, then resolve");
          one(
            "declined",
            "reason",
            "Reply why it stays as is (false positive, out of scope), then resolve",
          );
          one(
            "outdated",
            "note",
            "Outdated and its line is gone: re-check that, reply, then resolve",
          );
          one(
            "ask",
            "question",
            "Reply with a question for the person and leave it open for /check-in",
          );
        }
        if (has("done"))
          cmd.option(
            "--done",
            "Lift the hold: mark the PR ready to merge again (pr push does it too)",
          );
        if (has("no-pr")) cmd.option("--no-pr <reason>", "No PR — the fix is already on base");
        // SW-542: the gate no longer waits on host load; kept so scripts passing it still parse.
        if (has("wait")) cmd.addOption(new Option("--no-wait").hideHelp());
        if (has("tests"))
          cmd.option(
            "--tests",
            "Only the lint and test rows, on the uncommitted tree, before a PR file exists",
          );
        if (has("revert-only"))
          cmd.addOption(
            new Option(
              "--revert-only",
              "Only the revert-alone row: reverts each commit alone in a throwaway worktree",
            ).conflicts("tests"),
          );
        if (has("detach"))
          cmd.addOption(
            new Option(
              "--detach",
              "Run outside this session and follow the log: the run survives this command being stopped, and the same command follows it again",
            ).conflicts("json"),
          );
        if (has("autosquash"))
          cmd.option(
            "--autosquash",
            "Fold each fixup! commit onto the merge-base as pr autosquash does, regenerating at each commit",
          );
        if (has("install"))
          cmd
            .option(
              "--install",
              "Install a schedule (launchd on macOS, else crontab) that runs `pr watch` every 10 minutes",
            )
            .option("--uninstall", "Remove that schedule");
        cmd.option("--json", "Print the result as JSON");
      },
      namespace: (positionals, o) => {
        const args = positionals.filter((a) => a != null) as string[];
        // Commander reads `--no-pr <reason>` as `pr`: true by default, the reason when given.
        const noPr = typeof o.pr === "string" ? o.pr : null;
        const pr = action === "adopt" && noPr === null ? (args[0] ?? null) : null;
        // `pr thread [repo] <thread>`: commander takes no optional before a required one, so one value is the thread.
        if (action === "thread")
          return {
            action,
            repo: args.length > 1 ? (args[0] ?? null) : null,
            thread: args.at(-1) ?? null,
            fixed: o.fixed ?? null,
            declined: o.declined ?? null,
            outdated: o.outdated ?? null,
            ask: o.ask ?? null,
            json: Boolean(o.json),
          };
        // `pr hold [repo] "<reason>"` the same way; with --done the one value is the repo.
        if (action === "hold")
          return {
            action,
            repo: o.done || args.length > 1 ? (args[0] ?? null) : null,
            reason: o.done ? (args[1] ?? null) : (args.at(-1) ?? null),
            done: Boolean(o.done),
            json: Boolean(o.json),
          };
        return {
          action,
          pr,
          noPr,
          repo: args[pr ? 1 : 0] ?? null,
          slug: o.slug ?? null,
          wait: o.wait !== false,
          tests: Boolean(o.tests),
          revertOnly: Boolean(o.revertOnly),
          autosquash: Boolean(o.autosquash),
          detach: Boolean(o.detach),
          json: Boolean(o.json),
          install: Boolean(o.install),
          uninstall: Boolean(o.uninstall),
        };
      },
    }),
  ),
  ...(
    [
      ["view", "Print the issue", ["json", "attachments"]],
      ["update", "Change the issue's status and/or add a comment", ["status", "comment"]],
      [
        "create",
        "File a new issue and print its URL (Jira)",
        [
          "project",
          "type",
          "title",
          "body-file",
          "relates",
          "component",
          "blocks",
          "blocked-by",
          "no-group",
        ],
      ],
      [
        "start",
        "Move the workspace's issue (or <ref>) to in progress and fast-forward its worktrees",
        ["attach"],
      ],
      [
        "ready",
        "List a project's open work in priority order. The project is --project, else the workspace's, else its issue's Jira key, else the default or only one. With next_wave.machine in config.yaml, leaves out work labelled for another machine",
        ["project", "json"],
      ],
      [
        "search",
        "List a project's open issues that match the words, to comment on or relate one before filing. The project is chosen as for ready: inside a workspace with no projects: entry, its issue's Jira key",
        ["project", "json"],
      ],
      [
        "assign",
        "Assign issues to you; one held by someone else is reported and left alone",
        ["to", "json"],
      ],
    ] as const
  ).map(
    ([action, description, flags]): CommandSpec => ({
      name: `issue ${action}`,
      group: "PRs and issues:",
      help: "",
      load: () => import("./commands/issue.js"),
      configure: (cmd) => {
        cmd.description(description);
        if (action === "search")
          cmd.argument("<terms...>", "Words to look for in open issues (SW-1312)");
        else if (action === "assign") cmd.argument("<refs...>", "Issue IDs to assign");
        else if (action !== "create" && action !== "ready")
          cmd.argument(
            "[ref]",
            "Issue ID; omit inside a workspace to use its .werkmeister/workspace.yml issue",
          );
        const options: Record<string, [string, string]> = {
          json: ["--json", "Print JSON"],
          attachments: [
            "--attachments <dir>",
            "Also save the issue's attachments (Jira) into <dir>, created if missing",
          ],
          status: ["--status <name>", "Move the issue to this status"],
          comment: ["--comment <text>", "Add this comment"],
          to: ["--to <who>", "Who to assign to: me (the default, and the only value)"],
          project: [
            "--project <key>",
            action === "create"
              ? "The Jira project key to file in"
              : "A project from projects: in config.yaml, or a Jira project key",
          ],
          type: ["--type <type>", "bug, feature or task (mapped to the tracker's issue type)"],
          title: ["--title <text>", "The issue's summary"],
          "body-file": [
            "--body-file <path>",
            "The issue's description, from a file (- for stdin, except in an autonomous workspace)",
          ],
          relates: ["--relates <issue>", "Link the new issue 'relates to' this one (repeatable)"],
          component: [
            "--component <name>",
            "The component to set; default: the one whose paths hold the files the body names",
          ],
          blocks: [
            "--blocks <issue>",
            "The new issue blocks this one: link it and rank it above (repeatable)",
          ],
          "blocked-by": [
            "--blocked-by <issue>",
            "This issue blocks the new one: link it and rank the new one below (repeatable)",
          ],
          "no-group": ["--no-group", "Don't add the new issue to an open group"],
          attach: [
            "--attach",
            "Record <ref> as the workspace's issue in .werkmeister/workspace.yml (no init rerun, stages/ untouched)",
          ],
        };
        for (const f of flags)
          if (f === "relates" || f === "blocks" || f === "blocked-by")
            cmd.option(...options[f], (v: string, prev: string[] = []) => [...prev, v]);
          else cmd.option(...options[f]);
      },
      namespace: ([ref], o) => ({
        action,
        // `search` and `assign` take theirs variadic; every other action one optional ref.
        ref: Array.isArray(ref) ? ref.join(" ") : (ref ?? null),
        ...(action === "assign" ? { to: o.to ?? "me" } : {}),
        json: Boolean(o.json),
        status: o.status ?? null,
        comment: o.comment ?? null,
        project: o.project ?? null,
        type: o.type ?? null,
        title: o.title ?? null,
        bodyFile: o.bodyFile ?? null,
        relates: o.relates ?? [],
        component: o.component ?? null,
        blocks: o.blocks ?? [],
        blockedBy: o.blockedBy ?? [],
        group: o.group !== false,
        attach: Boolean(o.attach),
        attachments: o.attachments ?? null,
      }),
    }),
  ),
  ...(
    [
      ["list", "List the projects: tracker, site or org, key or repos, board, default"],
      [
        "add",
        "Add a project, asking for what the flags leave out; a Jira site's token is asked once and checked before saving",
      ],
      ["remove", "Remove a project; refused while a workspace uses it"],
      ["default", "Make a project the default"],
      [
        "env",
        'Print a Jira project\'s JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN as exports; only inside eval "$(…)", never bare in an agent session',
      ],
    ] as const
  ).map(
    ([action, description]): CommandSpec => ({
      name: `project ${action}`,
      group: "PRs and issues:",
      help: "",
      load: () => import("./commands/project.js"),
      configure: (cmd) => {
        cmd.description(description);
        if (action === "list") cmd.option("--json", "Print JSON");
        else if (action === "add")
          cmd
            .argument("[name]", "The project's name: lowercase letters, digits and hyphens")
            .option("--jira-site <site>", "Jira: the site, e.g. acme.atlassian.net")
            .option("--email <email>", "Jira: the account email the API token belongs to")
            .option("--key <KEY>", "Jira: the project key (leave out for the whole site)")
            .option("--github-org <org>", "GitHub: the org (owner) whose issues it holds")
            .option(
              "--repo <owner/repo>",
              "GitHub: a repo whose issues it holds (repeatable)",
              (v: string, prev: string[] = []) => [...prev, v],
            )
            .option("--board-id <id>", "The board to read ready work from")
            .option("--ready <column>", "The board column that means ready to start")
            .option("--default", "Make it the default project");
        else cmd.argument("<name>", "The project's name");
      },
      namespace: ([name], o) => ({
        action,
        name: name ?? null,
        json: Boolean(o.json),
        jiraSite: o.jiraSite,
        email: o.email,
        key: o.key,
        githubOrg: o.githubOrg,
        repo: o.repo ?? [],
        boardId: o.boardId,
        ready: o.ready,
        default: Boolean(o.default),
      }),
    }),
  ),
];

const cliVersion = (): string =>
  JSON.parse(fs.readFileSync(path.join(_REPO_ROOT, "package.json"), "utf8")).version;

/** SW-404: the command's logger, bound to it and, unless it names another, to the workspace the cwd is in. */
function commandLogger(command: string, args: Namespace, flag: string | undefined): Logger {
  const level = resolveLevel(flag);
  // Before any reporter is installed, so straight to stderr.
  if (level.invalid) console.error(`[warn] unknown log level "${level.invalid}", using error`);
  const workspaceDir = logWorkspaceDir(
    findWorkspaceRoot(process.cwd(), candidateWorkspaceRoots()) ?? undefined,
    args,
  );
  return createLogger(
    {
      app: "cli",
      command,
      pid: process.pid,
      version: cliVersion(),
      commit: BUILD_STAMP?.sha,
      ...(workspaceDir ? workspaceBindings(workspaceDir) : {}),
    },
    { workspaceDir, level: level.level, stderr: level.explicit },
  );
}

async function dispatch(spec: CommandSpec, args: Namespace): Promise<void> {
  // SW-106 dropped the ~/.sandbox fallback: say so instead of running on an empty config. // name-check: ignore
  const home = os.homedir();
  if (
    spec.name !== "machine migrate" &&
    fs.existsSync(path.join(home, ".sandbox")) && // name-check: ignore
    !fs.existsSync(path.join(home, ".werkmeister"))
  ) {
    console.error(
      `${Colors.RED}Found ~/.sandbox but no ~/.werkmeister: run 'werkmeister machine migrate' first.${Colors.RESET}`, // name-check: ignore
    );
  }
  let mod: { run: (args: Namespace) => void | Promise<void> };
  try {
    mod = await spec.load(args);
  } catch (e) {
    currentLogger().error({ err: e }, "command failed to load");
    if ((e as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") {
      console.log(
        `${Colors.RED}Failed to load command '${spec.name}': ${(e as Error).message}${Colors.RESET}`,
      );
      process.exit(1);
    }
    throw e;
  }

  try {
    await mod.run(args);
  } catch (e) {
    // A `SandboxError` stands in for a site that printed `[err] <msg>` through
    // the reporter, so it goes back through the reporter; `WorkspaceError` is a
    // subclass whose ~45 sites have always printed `Error: <msg>`, so it stays
    // on the second branch.
    //
    // NO_CAPACITY (SW-675) and DOCKER_UNANSWERED (SW-1561) exit 75 (EX_TEMPFAIL): not a failure, rerun later.
    currentLogger().error({ err: e }, "command failed");
    if (e instanceof SandboxError && e.code !== WORKSPACE_ERROR_CODE) {
      // Logged just above, with its stack: no second line through the tee (SW-1178).
      error(e.message, { tee: false });
    } else {
      console.log(`${Colors.RED}Error: ${(e as Error).message}${Colors.RESET}`);
    }
    if (envVar("DEBUG")) {
      throw e;
    }
    const later = ["NO_CAPACITY", "DOCKER_UNANSWERED"];
    process.exit(e instanceof SandboxError && later.includes(e.code) ? 75 : 1);
  }
}

/**
 * `werkmeister __complete` — the callback behind bash's `complete -C`, which hands
 * us the line in COMP_LINE/COMP_POINT and reads newline-separated candidates
 * back off stdout. One code path covers bash and zsh (via bashcompinit), which
 * is why there is no generated per-shell completion script to keep in sync:
 * the candidates come straight off the commander program built above, so a new
 * entry in SPECS completes without touching anything here.
 *
 * Hook it up with (zsh needs the first line, bash does not):
 *     autoload -Uz +X bashcompinit && bashcompinit
 *     complete -C 'werkmeister __complete' werkmeister w9r
 */
async function completeLine(program: Command): Promise<void> {
  const line = (process.env.COMP_LINE ?? "").slice(0, Number(process.env.COMP_POINT ?? 0));
  const words = line.split(/\s+/);
  // A line ending in a space is starting a fresh word, not extending the last one.
  const current = line.endsWith(" ") ? "" : (words.pop() ?? "");
  const cmd = program.commands.find((c) => c.name() === words[1]);

  let candidates: string[] = [];
  if (!cmd) {
    candidates = program.commands.map((c) => c.name());
  } else if (current.startsWith("-")) {
    candidates = cmd.options.flatMap((o) => (o.long ? [o.long] : []));
  } else if (cmd.registeredArguments.length) {
    // ponytail: every positional completes as a feature name, so `logs
    // <feature> [service]` offers features in the service slot too, and the
    // list is the workspaces on disk rather than the features actually up
    // (that would be getAllSlots(), i.e. docker on every TAB). Split per
    // argument, or add the slot lookup, if either ever grates.
    candidates = ["infra"];
    try {
      const { listWorkspaces } = await import("werkmeister-core");
      const { workspaces } = await listWorkspaces();
      candidates.push(...workspaces.map((w) => w.name));
    } catch {
      // An unreadable workspaces root is not worth spilling an error message
      // into the user's completion buffer over.
    }
  }

  console.log(candidates.filter((c) => c.startsWith(current)).join("\n"));
}

/** Set while `__parse --batch` parses one set: commander's error output for that set lands here. */
let batchErr: string[] | undefined;

/**
 * SW-754: `__parse --batch '<json argv sets>'` parses every set in one process and prints one
 * JSON line per set, so spellings.test.ts starts the CLI once instead of once per spelling.
 * Each set gets a fresh program from cli(), so no option state carries to the next set.
 */
async function parseBatch(json: string | undefined): Promise<void> {
  const sets: unknown = JSON.parse(json ?? "null");
  const isArgv = (s: unknown) =>
    Array.isArray(s) && s.length > 0 && s.every((a) => typeof a === "string");
  // An empty set would reach outputHelp() and process.exit(0), ending the batch.
  if (!Array.isArray(sets) || !sets.length || !sets.every(isArgv))
    throw new Error("__parse --batch takes a JSON array of non-empty argv arrays");
  const { log, error } = console;
  const [node, script] = process.argv;
  for (const set of sets as string[][]) {
    const out: string[] = [];
    const err: string[] = [];
    batchErr = err;
    console.log = (...a: unknown[]) => out.push(a.join(" "));
    console.error = (...a: unknown[]) => err.push(`${a.join(" ")}\n`);
    // cli() reads process.argv throughout; swapping it keeps cli() the same code a single parse runs.
    process.argv = [node, script, "__parse", ...set];
    let result: object;
    try {
      await cli();
      result = { ...JSON.parse(out.join("\n")), stderr: err.join("") };
    } catch (e) {
      if (!(e instanceof CommanderError)) throw e;
      result = { stderr: err.join(""), exitCode: e.exitCode };
    } finally {
      Object.assign(console, { log, error });
      batchErr = undefined;
    }
    console.log(JSON.stringify(result));
  }
}

export async function main(): Promise<void> {
  if (process.argv[2] === "__parse" && process.argv[3] === "--batch")
    return parseBatch(process.argv[4]);
  // Stands aside for a command that claims SIGINT to run its own cleanup first
  // — see lib/interrupt.ts for why this handler being registered first was a bug.
  // Once per process: a second listener would read as a command claiming Ctrl-C.
  installDefaultInterrupt(process, () => console.log(`\n${Colors.RED}Interrupted${Colors.RESET}`));
  await cli();
}

async function cli(): Promise<void> {
  const program = new Command();
  const err = batchErr;
  // Subcommands added below inherit both, so a refused set throws instead of exiting the batch.
  if (err) program.exitOverride().configureOutput({ writeErr: (s) => err.push(s) });
  // Kept for `__reference`: commander keeps after-help text only as an event listener.
  const helpText = new Map<string, string>();
  const withHelp = (cmd: Command, key: string, text: string) => {
    helpText.set(key, text);
    cmd.addHelpText("after", `\n${text}`);
  };
  program
    .name("werkmeister")
    .description(BANNER)
    .version(cliVersion())
    .option(
      "--log-level <level>",
      "Log at this level or above (error, warn, info, debug, trace), and copy log lines to stderr. Default: error, file only. Same as WERKMEISTER_LOG_LEVEL",
    )
    .helpOption("-h, --help", "show this help message and exit");

  // `__parse <argv…>`: print the command and args namespace instead of running it, so a
  // test can pin every spelling's parse without docker or a workspace.
  const parseOnly = process.argv[2] === "__parse";
  if (parseOnly) process.argv.splice(2, 1);

  const nouns = new Map<string, Command>();
  const nounCommand = (noun: string, group: string): Command => {
    let cmd = nouns.get(noun);
    if (!cmd) {
      const meta = NOUNS[noun];
      if (!meta) throw new Error(`SPECS names unknown noun '${noun}'`);
      cmd = program
        .command(noun, { hidden: noun === "internal" })
        .helpGroup(group)
        .description(meta.description);
      if (meta.alias) cmd.alias(meta.alias);
      if (meta.help) withHelp(cmd, noun, meta.help);
      nouns.set(noun, cmd);
    }
    return cmd;
  };

  // *warnAs* marks a hidden pre-SW-186 spelling: it warns on stderr (stdout carries
  // hook and --json output), then runs exactly what the new spelling runs.
  const addCommand = (
    parent: Command,
    spec: CommandSpec,
    name: string,
    warnAs?: (args: Namespace) => string,
  ) => {
    const cmd = parent.command(name, { hidden: Boolean(warnAs) });
    if (parent === program && !warnAs) cmd.helpGroup(spec.group);
    if (spec.help) withHelp(cmd, warnAs ? name : spec.name, spec.help);
    spec.configure(cmd);
    cmd.action(async (...actionArgs) => {
      // commander passes (positional..., opts, command)
      const cmdObj = actionArgs.at(-1) as Command;
      const opts = cmdObj.opts();
      const positionals = actionArgs.slice(0, -2);
      const args = spec.namespace(positionals, opts);
      if (warnAs) console.error(deprecation(name, warnAs(args)));
      if (parseOnly) {
        console.log(JSON.stringify({ command: spec.name, args }));
        return;
      }
      // One wrap per command: everything it and the library call print through
      // this reporter, and nothing outside a command has a sink at all.
      const log = commandLogger(spec.name, args, cmdObj.optsWithGlobals()["logLevel"]);
      await withReporter(ttyReporter, () => withLogger(log, () => dispatch(spec, args)));
    });
  };

  const byGroup = [...SPECS].sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
  for (const spec of byGroup) {
    const [noun, verb] = spec.name.split(" ");
    if (spec.deprecated) addCommand(program, spec, spec.name, spec.deprecated);
    else if (verb) addCommand(nounCommand(noun, spec.group), spec, verb);
    else addCommand(program, spec, spec.name);
    // `up infra` and the like moved to `infra <verb>`, not `feature <verb>`.
    const infraVerb = `infra ${verb}`;
    const hasInfraVerb = SPECS.some((s) => s.name === infraVerb);
    if (spec.old)
      addCommand(program, spec, spec.old, (a) =>
        hasInfraVerb && a.feature === "infra" ? infraVerb : spec.name,
      );
  }

  // `dashboard` and `mcp` name the two sibling apps, each with its own
  // dist/main.js. The ./werkmeister wrapper intercepts both before this file loads
  // (it is the only place that can resolve a node runtime), so these two
  // registrations exist for --help parity and to give a useful message to
  // anyone running dist/main.js directly. Neither takes a transport flag: the
  // wrapper launches `mcp` over stdio, and `werkmeister infra connect` starts the HTTP modes.
  for (const [name, description, help] of [
    ["dashboard", "Run the localhost workspaces dashboard in the foreground", dashboardHelp],
    [
      "mcp",
      "Launch the stdio proxy to the werkmeister daemon (Claude Desktop, the werkmeister plugin)",
      mcpHelp,
    ],
  ] as const) {
    // The pre-SW-186 spellings stay registered (hidden) so `node dist/main.js mcp` still explains itself.
    for (const [parent, key] of [
      [nounCommand("internal", "Internal:"), `internal ${name}`],
      [program, name],
    ] as const) {
      const cmd = parent.command(name, { hidden: parent === program }).description(description);
      withHelp(cmd, key, help);
      cmd.action(() => {
        // stderr, not stdout: an MCP client that got this far is reading stdout
        // as JSON-RPC, and printing English onto that channel is what made the
        // previous version of this stub look like a crashed server.
        console.error(
          `\`werkmeister ${key}\` launches a sibling app and must be run through the ` +
            "./werkmeister wrapper, which locates a node runtime and the app's entrypoint.",
        );
        process.exit(1);
      });
    }
  }

  // Listed for --help and the docs check only: main() hands `internal acp` raw argv before
  // commander parses, so its agent's own flags never meet commander.
  nounCommand("internal", "Internal:")
    .command("acp")
    .description(
      "ACP relay (experimental): run an ACP agent (claude-agent-acp, or the one after --) for an " +
        "ACP chat panel such as Zed or Multicoder, and send each step to the daemon for the views",
    )
    .allowUnknownOption()
    .allowExcessArguments()
    .action(() => {});

  program.commandsGroup("Internal:").helpCommand(true);

  if (process.argv[2] === "__complete") {
    return completeLine(program);
  }

  // SW-81: commander's model as JSON, for docs:gen's CLI reference and docs:check's flag list.
  if (process.argv[2] === "__reference") {
    // commander has no public getter for `.hidden`.
    const isHidden = (c: Command) => Boolean((c as unknown as { _hidden?: boolean })._hidden);
    const entry = (c: Command, name: string, group: string, hidden: boolean) => ({
      name,
      usage: c.usage().replace(/^\[options\] ?/, ""),
      description: c.description(),
      hidden,
      group,
      help: helpText.get(name) ?? "",
      options: c.options.map((o) => ({
        flags: o.flags,
        long: o.long,
        description: o.description,
        hidden: o.hidden,
      })),
    });
    // SW-186: one entry per `<noun> <verb>`; a noun gets its own entry only when it has a help.md (pr, issue).
    const reference = program.commands.flatMap((c) => {
      const self = entry(c, c.name(), c.helpGroup(), isHidden(c));
      if (!c.commands.length) return [self];
      const verbs = c.commands.map((v) =>
        entry(v, `${c.name()} ${v.name()}`, c.helpGroup(), isHidden(c) || isHidden(v)),
      );
      return helpText.has(c.name()) ? [self, ...verbs] : verbs;
    });
    console.log(JSON.stringify(reference));
    return;
  }

  // Not for hooks (`internal`, or `hooks` before SW-186): they run on every tool call,
  // and git would be a spawn each. Nor SessionEnd's stop, inside its exit budget.
  const hookCall =
    ["internal", "hooks"].includes(process.argv[2] ?? "") || process.argv.includes("--if-idle");
  if (!parseOnly && !hookCall) {
    const warning = staleBuildWarning(BUILD_STAMP, path.resolve(_REPO_ROOT, "../.."));
    if (warning) {
      console.error(warning);
      // SW-555: under internal branch-cli a stale dist would silently test old code.
      if (process.env.WERKMEISTER_BRANCH_CLI === "1") process.exit(2);
    }
    expectDaemonBuild(() => buildOf(appEntryPath(MCP)));
  }

  // SW-292: raw argv, so the werkmeister args it runs (`--services`, `--then`…) never meet commander.
  if (process.argv[2] === "internal" && process.argv[3] === "fixture") {
    await (await import("./commands/fixture.js")).run(process.argv.slice(4));
    return;
  }
  // Raw argv too: the agent's own flags follow `--`. stdout is the ACP channel, so nothing above prints there.
  if (process.argv[2] === "internal" && process.argv[3] === "acp") {
    await (await import("./commands/acp.js")).run(process.argv.slice(4));
    return;
  }
  if (process.argv[2] === "internal" && process.argv[3] === "branch-cli") {
    await (await import("./commands/branch_cli.js")).run(process.argv.slice(4));
    return;
  }

  if (process.argv.length <= 2) {
    program.outputHelp();
    process.exit(0);
  }

  await program.parseAsync(process.argv);
}

await main();
