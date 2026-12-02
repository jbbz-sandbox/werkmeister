/**
 * werkmeister machine setup [--check] [--yes]
 *
 * The guided first-run (and re-run) of a werkmeister machine. Walks through every
 * prerequisite that lives outside the checkout, writing the machine-global
 * config in `~/.werkmeister` and converging the rest:
 *
 * The wizard asks everything up front, in ten sections:
 *
 *   1. paths        — repos root and workspaces root (`paths:`), plus the
 *                     GitHub locations `overrides.workspace_repo` and
 *                     `overrides.github_org`
 *   2. browser      — which browser `werkmeister feature open` launches (`overrides.browser`)
 *   3. ingress      — base domains + cert directory (`ingress:`)
 *   4. registry     — which repo fragments will generate services.yaml; demo clone; k8s context
 *   5. issues       — the issue tracker (`overrides.issue_tracker`), plus that
 *                     tracker's own setup (e.g. OPTIONAL Jira REST credentials
 *                     for the dashboard fast path, or the registry repos under
 *                     `github_org` for GitHub)
 *   6. telepresence — OPTIONAL OSS client, via Homebrew
 *   7. plugins      — OPTIONAL Claude Code plugins (superpowers, ponytail), asked one by one
 *   8. editor       — OPTIONAL `yaml.schemas` entries in VS Code's user settings,
 *                     and the Werkmeister Workspaces extension the package ships
 *   9. standards    — OPTIONAL Claude Code read access to the standards dir
 *  10. pr watch     — OPTIONAL launchd agent / crontab line running `pr watch` every 10 minutes
 *
 * then writes the config (including `werkmeister` tab completion in ~/.zshrc) and
 * converges the machine (werkmeister-core/machine_setup):
 * seeding the `~/.werkmeister` registry files (or migrating them up from a legacy
 * `infra/config/` checkout), the werkmeister plugin, the
 * companion sandbox-workspace checkout, the TLS certificate covering every
 * routed hostname, and the four optional prerequisites above.
 *
 * Every step is idempotent, so re-running after adding a service or changing a
 * domain converges just what changed. Nothing is written before the last
 * question is answered — Ctrl-C at any prompt leaves the machine untouched.
 *
 *   werkmeister machine setup            # interactive wizard
 *   werkmeister machine setup --check    # report only; no prompts, no writes, nonzero on drift
 *   werkmeister machine setup --yes      # non-interactive; accept defaults, skip optional installs
 *
 * Every mode first checks a harness, git, Node 22 and Docker + Compose; a miss
 * exits 1 before any prompt or write (SW-637).
 *
 * `--check` and `--yes` never prompt, so both are safe in CI. Plugin changes
 * reach only NEW Claude Code sessions — a running session keeps the plugin
 * snapshot it launched with.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { BROWSER_PROMPT, BROWSERS, DEFAULT_BROWSER } from "werkmeister-core/browser";
import { expandUser, sharedProxySkipReason } from "werkmeister-core/config";
import { ingressHostnames } from "werkmeister-core/feature_routing";
import type { PromptSpec } from "werkmeister-core/global_config";
import * as gc from "werkmeister-core/global_config";
import { loadIssueTracker, TRACKER_IDS, trackerById } from "werkmeister-core/issue_tracker";
import {
  checkPrerequisites,
  claudeStandardsDirState,
  claudeUserSettingsPath,
  editorSchemaState,
  githubOwners,
  OPTIONAL_PLUGINS,
  originMismatch,
  prWatchScheduleState,
  runSetup,
  type Step,
  vscodeExtensionState,
  vscodeSettingsPath,
  WORKSPACE_ROOT_REPO,
  workspaceRepoUrl,
} from "werkmeister-core/machine_setup";
import {
  discoverFragments,
  FRAGMENT_REL,
  inheritedK8sContext,
} from "werkmeister-core/registry_sync";
import { getKubeContext } from "werkmeister-core/sdk";
import { Colors, getSandboxRoot, info, success, warn } from "../lib/config.js";
import { confirm, prompt, runWizard } from "../lib/wizard.js";

function heading(text: string): void {
  console.log(`\n${Colors.BOLD}${text}${Colors.RESET}`);
}

/** What the wizard collected, handed to `runSetup` as options. */
interface Answers {
  workspaceRepo: string;
  repointWorkspaceOrigin: boolean;
  demo: boolean;
  k8sContext: string;
  installTelepresence: boolean;
  optionalPlugins: string[];
  mapEditorSchemas: boolean;
  installVscodeExtension: boolean;
  grantStandardsDir: boolean;
  installPrWatch: boolean;
  installDaemon: boolean;
  skipSudo: boolean;
}

/**
 * Collect config answers and persist `~/.werkmeister/config.yaml` + its projections.
 *
 * Returns the setup-step answers that are NOT stored in the YAML (one-shot
 * choices like "seed the demo registry" or "install telepresence").
 */
async function configureMachine(interactive: boolean): Promise<Answers> {
  // Not load(): fail before the wizard and writeSecret, not at save() once every answer is in.
  const cfg = gc.loadForWrite();
  const currentIngress = gc.loadIngress(cfg);

  // --- 1. paths -----------------------------------------------------------
  heading("1. Paths & the workspace repo");
  // `resolvedPaths` is read back as it fills, so the workspaces root defaults
  // under whatever repos root was just answered.
  const resolvedPaths: Record<string, string> = {};
  const pathDefault = (spec: PromptSpec): string => gc.pathDefault(spec.key, cfg, resolvedPaths);

  if (interactive) {
    await runWizard(gc._CONFIG_PROMPTS, resolvedPaths, pathDefault, {
      intro: "Where your repos and per-feature workspaces live. Defaults in [brackets].",
    });
  } else {
    // Non-interactive: take the default for each, and SAY so — an unattended
    // run that silently picks paths is impossible to audit after the fact.
    for (const spec of gc._CONFIG_PROMPTS) {
      resolvedPaths[spec.key] = pathDefault(spec);
      info(`  ${spec.key}: ${resolvedPaths[spec.key]}`);
    }
  }

  // Who on GitHub this machine works against: the repo whose worktrees become
  // each workspace root (defaulting to the running user's own — a team shares
  // workspace configs by pointing every machine at the same
  // <org>/sandbox-workspace), and the org owning the service repos.
  //
  // One gh round-trip, reused for both the defaults and the offered choices.
  const owners = githubOwners();
  if (!owners.length) {
    warn(
      "  `gh` could not name your GitHub account, so these are not prefilled — " +
        "run `gh auth login` and re-run to pick from your orgs, or type them by hand.",
    );
  }
  const withChoices = (spec: PromptSpec, values: string[]): PromptSpec =>
    values.length ? { ...spec, choicesFn: () => values } : spec;

  const resolvedGh: Record<string, string> = {};
  const ghPrompts = [
    withChoices(
      gc._WORKSPACE_REPO_PROMPT,
      owners.map((o) => `${o}/${WORKSPACE_ROOT_REPO}`),
    ),
    withChoices(gc._GITHUB_ORG_PROMPT, owners),
  ];
  const ghDefault = (spec: PromptSpec): string => {
    if (spec.key === "workspace_repo") {
      // owners[0] is the personal account — the safe default; sharing with a
      // team is the deliberate choice of picking an org from the list.
      return gc.loadWorkspaceRepo(cfg) || (owners[0] ? `${owners[0]}/${WORKSPACE_ROOT_REPO}` : "");
    }
    // Read after the repo answer above (runWizard prompts in order), so
    // answering `acme/sandbox-workspace` pre-fills the org as `acme`.
    return (
      (cfg.overrides?.github_org as string) || (resolvedGh.workspace_repo ?? "").split("/")[0] || ""
    );
  };

  if (interactive) {
    await runWizard(ghPrompts, resolvedGh, ghDefault, {
      intro:
        "GitHub locations. The workspace repo hosts the per-workspace configs " +
        "at the root of every feature workspace — enter a shared " +
        "<org>/sandbox-workspace to share them with your team, or keep your own.",
    });
  } else {
    for (const spec of ghPrompts) {
      resolvedGh[spec.key] = ghDefault(spec);
      info(`  ${spec.key}: ${resolvedGh[spec.key] || "(unset — `gh` named no user)"}`);
    }
  }

  // SW-205: an existing clone keeps its old origin when workspace_repo changes.
  // Non-interactive runs leave it alone; the repo step then fails with the commands.
  const recordCheckout = path.join(expandUser(resolvedPaths.repos_root), WORKSPACE_ROOT_REPO);
  const staleOrigin =
    resolvedGh.workspace_repo && fs.existsSync(path.join(recordCheckout, ".git"))
      ? originMismatch(recordCheckout, workspaceRepoUrl(resolvedGh.workspace_repo))
      : null;
  const repointWorkspaceOrigin =
    interactive && staleOrigin
      ? await confirm(
          `  ${recordCheckout}'s origin is ${staleOrigin}. Repoint it to ` +
            `${workspaceRepoUrl(resolvedGh.workspace_repo)} (keeping the old URL as a remote)?`,
          true,
        )
      : false;

  // --- 2. browser -----------------------------------------------------------
  heading("2. Browser");
  const resolvedBrowser: Record<string, string> = {};
  const browserDefault = () => (cfg.overrides?.browser as string) || DEFAULT_BROWSER;

  if (interactive) {
    await runWizard([BROWSER_PROMPT], resolvedBrowser, browserDefault, {
      intro: "Which browser `werkmeister feature open` launches.",
    });
  } else {
    resolvedBrowser.browser = browserDefault();
    info(`  browser: ${resolvedBrowser.browser}`);
  }
  if (
    BROWSERS[resolvedBrowser.browser]?.engine !== "chromium" &&
    resolvedBrowser.browser !== "safari"
  ) {
    warn(
      `  ${BROWSERS[resolvedBrowser.browser].label} isn't wired up yet -- ` +
        "`werkmeister feature open` will error until it's picked to chrome/chromium/brave/edge/safari.",
    );
  }

  // --- 3. ingress ---------------------------------------------------------
  heading("3. Ingress");
  const resolvedIngress: Record<string, string> = {};
  const ingressDefault = (spec: PromptSpec): string =>
    String(currentIngress[spec.key as keyof gc.IngressSettings] ?? "");

  if (interactive) {
    await runWizard(gc._INGRESS_PROMPTS, resolvedIngress, ingressDefault, {
      intro:
        "Public hostnames Caddy terminates. Each routed service is served at " +
        "<service>.<domain>; these domains also drive the TLS certificate and " +
        "your /etc/hosts entries.",
    });
  } else {
    for (const spec of gc._INGRESS_PROMPTS) {
      resolvedIngress[spec.key] = ingressDefault(spec);
      info(`  ${spec.key}: ${resolvedIngress[spec.key]}`);
    }
  }

  // --- 4. registry --------------------------------------------------------
  heading("4. Service registry");
  const servicesYaml = gc.servicesYamlPath();
  const reposRoot = expandUser(resolvedPaths.repos_root);
  let demo = false;
  // An existing hand-written registry's context is the default (and the
  // non-interactive value): a `--yes` upgrade must not silently retarget
  // `werkmeister infra intercept` at the default cluster.
  let k8sContext = inheritedK8sContext(servicesYaml) ?? "orbstack";

  let fragments: string[] = [];
  try {
    fragments = discoverFragments(reposRoot).map((f) => f.repo);
  } catch {
    // A broken fragment is reported by the registry step itself.
  }
  if (fragments.length) {
    info(
      `${servicesYaml} will be generated from ${fragments.length} repo fragment(s): ${fragments.join(", ")}.`,
    );
  } else {
    info(`No <repo>/${FRAGMENT_REL} found under ${reposRoot}.`);
    info(
      "Clone your team's repos there and re-run `werkmeister machine setup`, or try the demo apps.",
    );
  }
  // SW-641: the demo backend reaches postgres and redis only through k8s-forwards.
  const demoNeedsKube = !fragments.includes("demo-services") && !(await getKubeContext()).context;
  if (demoNeedsKube) {
    info("  Skipping the demo apps: they need a Kubernetes cluster, and no kube context is set.");
  } else if (!fragments.includes("demo-services")) {
    demo = await confirm(
      "  Clone the demo apps (backend, frontend) so there is something to run?",
      false,
      interactive,
    );
  }
  if (!fs.existsSync(gc.servicesLocalYamlPath()) && interactive) {
    k8sContext = await prompt(
      "Kube context for `werkmeister infra intercept` (services.local.yaml k8s_context)",
      k8sContext,
    );
  }

  // --- 5. issue tracker (prompted here so all writes happen together) -----
  heading("5. Issue tracker");
  const resolvedIssues: Record<string, string> = {};
  const trackerDefault = () => loadIssueTracker(cfg);
  if (interactive) {
    await runWizard(
      [
        {
          key: "issue_tracker",
          label: "Issue tracker",
          help:
            "Where workspace issues come from and where agents file existing bugs. " +
            TRACKER_IDS.map(
              (id) => `${id}: ${trackerById(id).label} (e.g. ${trackerById(id).refExample})`,
            ).join("; ") +
            ".",
          acceptEmpty: false,
          pattern: `(${TRACKER_IDS.join("|")})`,
          choicesFn: () => [...TRACKER_IDS],
        },
      ],
      resolvedIssues,
      trackerDefault,
    );
  } else {
    resolvedIssues.issue_tracker = trackerDefault();
    info(`  issue_tracker: ${resolvedIssues.issue_tracker}`);
  }

  const jira: gc.JiraSettings = { ...gc.loadJira() };
  const jiraConfigured = Boolean(jira.base_url && jira.email && jira.api_token);
  if (resolvedIssues.issue_tracker === "github") {
    // Issues are per repo; the tracker is every repo the registry knows.
    const org = resolvedGh.github_org;
    if (!org) {
      warn("  No GitHub org set (section 1) — workspaces can only take owner/repo#n issue refs.");
    } else if (fragments.length) {
      info(`Tracking GitHub issues in: ${fragments.map((r) => `${org}/${r}`).join(", ")}.`);
    } else {
      info(`Tracking GitHub issues in every registry repo under ${org} (none registered yet).`);
    }
  } else if (resolvedIssues.issue_tracker === "jira" && jiraConfigured) {
    info(`Already configured for ${jira.email}.`);
  } else if (resolvedIssues.issue_tracker === "jira") {
    info(
      "A Jira API token lets the dashboard read tickets directly instead of " +
        "shelling out to the claude CLI. Entirely optional — skip to leave it out.",
    );
    if (await confirm("  Configure Jira credentials now?", false, interactive)) {
      jira.base_url = await prompt(
        "Jira base URL",
        jira.base_url ?? "https://your-org.atlassian.net",
      );
      jira.email = await prompt("Atlassian login email", jira.email ?? "");
      info(`  Create a token at ${"https://id.atlassian.com/manage-profile/security/api-tokens"}`);
      jira.api_token = await prompt("API token", jira.api_token ?? "", { secret: true });
    }
  }

  // --- 6. telepresence (optional) -----------------------------------------
  heading("6. Telepresence (optional)");
  info(
    "Only `werkmeister infra intercept` needs it — reroutes cluster traffic to a local container.",
  );
  const installTelepresence = await confirm(
    "  Install/upgrade the OSS client via Homebrew if it's missing or stale?",
    false,
    interactive,
  );

  // --- 7. optional plugins -------------------------------------------------
  heading("7. Claude Code plugins (optional)");
  info(
    "Nothing in werkmeister depends on these, so declining is a first-class answer " +
      "and `--check` stays green. One you already have is kept current either way.",
  );
  const optionalPlugins: string[] = [];
  for (const spec of OPTIONAL_PLUGINS) {
    if (await confirm(`  Install the ${spec.name} plugin (${spec.note})?`, false, interactive))
      optionalPlugins.push(spec.name);
  }

  // --- 8. editor schemas (optional) ----------------------------------------
  heading("8. VS Code (optional)");
  const editor = editorSchemaState();
  let mapEditorSchemas = false;
  if (!editor.present) {
    info("VS Code not found — skipping.");
  } else if (editor.error) {
    warn(`${vscodeSettingsPath()} does not parse (${editor.error}) — skipping.`);
  } else if (!Object.keys(editor.set).length && !editor.drop.length) {
    info("Already mapped.");
  } else {
    info(
      "Validates <repo>/.werkmeister/services.yaml and .werkmeister/workspace.yml against the " +
        "werkmeister's JSON Schemas (needs the redhat.vscode-yaml extension). Adds " +
        `\`yaml.schemas\` entries to ${vscodeSettingsPath()}; comments and other settings are kept.`,
    );
    mapEditorSchemas = await confirm(
      "  Add the schema mappings to your VS Code user settings?",
      false,
      interactive,
    );
  }
  const ext = vscodeExtensionState();
  let installVscodeExtension = false;
  if (ext.cli && ext.bundled && ext.installed !== ext.bundled.version) {
    info(
      "The Werkmeister Workspaces extension shows your feature workspaces, containers " +
        `and intercepts in a VS Code side bar (${ext.installed ?? "not installed"} → ${ext.bundled.version}).`,
    );
    installVscodeExtension = await confirm(
      "  Install the Werkmeister Workspaces extension?",
      false,
      interactive,
    );
  } else if (ext.cli && !ext.bundled) {
    info(
      `Werkmeister Workspaces extension: ${ext.installed ?? "not installed"}. A checkout bundles no .vsix, so ` +
        "setup can't install it — build it from packages/werkmeister-vscode (see the README).",
    );
  }

  // --- 9. Claude Code standards access (optional) -------------------------
  heading("9. Claude Code standards access (optional)");
  const standards = claudeStandardsDirState();
  let grantStandardsDir = false;
  if (!standards.present) {
    info("Claude Code settings dir not found — skipping.");
  } else if (standards.dirMissing && gc.load()["overrides"]?.["standards_dir"]) {
    // The default tree is still missing here only because setup seeds it below (SW-640).
    info(`Standards dir ${gc.standardsDirPath()} not found — skipping.`);
  } else if (standards.error) {
    warn(`${claudeUserSettingsPath()}: ${standards.error} — skipping.`);
  } else if (standards.granted) {
    info("Already granted.");
  } else {
    info(
      `Lets every Claude Code session read the coding standards in ${gc.standardsDirPath()} without a prompt. ` +
        `Adds it to \`permissions.additionalDirectories\` in ${claudeUserSettingsPath()}; other settings are kept.`,
    );
    // Default yes for a person at the prompt, but --yes must not edit a user-owned file uninvited.
    grantStandardsDir =
      interactive &&
      (await confirm("  Grant Claude Code read access to the standards dir?", true, interactive));
  }

  // --- 10. PR watch schedule (optional) ----------------------------------
  heading("10. PR watch schedule (optional)");
  const prWatch = prWatchScheduleState();
  let installPrWatch: boolean;
  if (prWatch.installed) {
    info(
      `Installed (${prWatch.where}); logs → ${prWatch.logFile}. ` +
        "Remove with `werkmeister pr watch --uninstall`.",
    );
    // Re-converge, even under --yes: rewrites only if the wrapper, PATH or log path moved.
    installPrWatch = true;
  } else {
    info(
      "Resumes terminal Claude sessions when their PR merges, ships or closes " +
        "(desktop sessions don't need it).",
    );
    installPrWatch = await confirm(
      `  Install a ${prWatch.kind === "launchd" ? "launchd agent" : "crontab line"} that runs ` +
        "`werkmeister pr watch` every 10 minutes?",
      false,
      interactive,
    );
  }

  // --- 11. Host daemon (macOS) --------------------------------------------
  // Default yes, --yes included: the VS Code extension and the SessionEnd stop
  // reach Docker only through it (SW-184).
  let installDaemon = false;
  if (process.platform === "darwin") {
    heading("11. Host daemon");
    info(
      "Runs the werkmeister daemon (the MCP server on port 3002) under launchd, so it " +
        "restarts if it dies. The VS Code extension and SessionEnd auto-stop talk to it.",
    );
    installDaemon = await confirm("  Install the launchd agent?", true, interactive);
  }

  // --- write ---------------------------------------------------------------
  // Every section the wizard never asks about (projects, budget, models…) is carried across
  // as is: dropping one would be a silent data loss (SW-852).
  const { api_token: jiraToken, ...jiraBlock } = jira;
  const newCfg: Record<string, any> = {
    ...cfg,
    version: 1,
    paths: {
      // Self-derived; stored only so env.sh can export WERKMEISTER_ROOT. save()
      // keeps the stored value unless this is the installed CLI (SW-363).
      werkmeister_root: String(getSandboxRoot()),
      repos_root: resolvedPaths.repos_root,
      workspaces_root: resolvedPaths.workspaces_root,
    },
    ingress: {
      local_domain: resolvedIngress.local_domain,
      remote_domain: resolvedIngress.remote_domain,
      certs_dir: resolvedIngress.certs_dir,
    },
    overrides: {
      ...(cfg.overrides ?? {}),
      browser: resolvedBrowser.browser,
      issue_tracker: resolvedIssues.issue_tracker,
      // Omitted rather than written empty when unresolvable, so a later run
      // (or `gh auth login`) can still supply them.
      ...(resolvedGh.workspace_repo ? { workspace_repo: resolvedGh.workspace_repo } : {}),
      ...(resolvedGh.github_org ? { github_org: resolvedGh.github_org } : {}),
    },
    ...(jira.base_url || jira.email || jiraToken ? { jira: jiraBlock } : {}),
  };

  // SW-945: the token lives in secrets.env; one typed here replaces a rotated one there.
  if (jiraToken?.trim()) gc.writeSecret("JIRA_API_TOKEN", jiraToken);
  const saved = gc.save(newCfg);
  const envSh = gc.writeEnvSh(newCfg);
  // SW-866: a WERKMEISTER_CONFIG_FILE or fixture home is a scratch run; the person's shell files aren't its own.
  const shellSkip = sharedProxySkipReason();
  const zshChanged = !shellSkip && gc.ensureZshenvSources();
  const completionChanged = !shellSkip && gc.ensureZshrcCompletion();
  const desktopChanged = gc.patchDesktopConfig();

  heading("Writing config");
  success(`Wrote ${saved}`);
  info(`Regenerated ${envSh}`);
  const leftAlone = `left alone (${shellSkip})`;
  info(
    `${gc.zshenvPath()}: ` +
      (shellSkip ? leftAlone : zshChanged ? "updated" : "already sources env.sh"),
  );
  info(
    `${gc.zshrcPath()}: ` +
      (shellSkip
        ? leftAlone
        : completionChanged
          ? "installed tab completion"
          : "tab completion already installed"),
  );
  if (fs.existsSync(gc.desktopConfigPath())) {
    info(
      `${path.basename(gc.desktopConfigPath())}: ` +
        (shellSkip
          ? leftAlone
          : desktopChanged
            ? "dropped stale env block"
            : "no env block to remove"),
    );
  }

  return {
    workspaceRepo: resolvedGh.workspace_repo,
    repointWorkspaceOrigin,
    demo,
    k8sContext,
    installTelepresence,
    optionalPlugins,
    mapEditorSchemas,
    installVscodeExtension,
    grantStandardsDir,
    installPrWatch,
    installDaemon,
    skipSudo: !interactive,
  };
}

/**
 * The hostnames the certificate must cover.
 *
 * Reads the registry that step 3 just seeded. Returns `[]` when the registry
 * is unreadable — a fresh machine that declined to seed one has no ingress to
 * certify, and failing setup over it would be wrong.
 */
function resolveHostnames(): string[] {
  try {
    return ingressHostnames();
  } catch {
    return [];
  }
}

/**
 * Print the report; return the number of REQUIRED failures.
 *
 * Three states, because two are not enough: a not-ok optional step (no
 * Telepresence, an unreachable companion repo, a stale Jira token) is a warning
 * that leaves the machine perfectly usable, and must not make setup exit 1.
 */
function report(steps: Step[]): number {
  heading("Prerequisites");
  for (const step of steps) {
    if (step.ok) {
      console.log(`${Colors.GREEN}✓${Colors.RESET} ${step.label}: ${step.detail}`);
    } else if (step.optional || step.pending) {
      console.log(`${Colors.YELLOW}⚠ ${step.label}: ${step.detail}${Colors.RESET}`);
    } else {
      console.log(`${Colors.RED}✗ ${step.label}: ${step.detail}${Colors.RESET}`);
    }
  }
  return steps.filter((s) => !s.ok && !s.optional && !s.pending).length;
}

export async function run(args: Record<string, unknown>): Promise<void> {
  const check = Boolean(args.check);
  const assumeYes = Boolean(args.yes);
  const prereqs = checkPrerequisites();

  // --check is a pure probe: no prompts, no writes, no config wizard.
  if (check) {
    const steps = await runSetup({ checkOnly: true, hostnames: resolveHostnames() });
    // Skip the "paths.X does not exist" problems — syncPathDirs already reports
    // each one, with the fix it would apply. Reporting both reads as two faults.
    const problems = gc.check(gc.load()).filter((p) => !/^paths\.\w+ does not exist/.test(p));
    for (const p of problems) {
      steps.unshift({ label: "global config", ok: false, detail: p });
    }
    steps.unshift(...prereqs);
    if (report(steps)) {
      warn("Prerequisites out of date — run `werkmeister machine setup` to converge.");
      process.exit(1);
    }
    success("All required werkmeister prerequisites are in order.");
    return;
  }

  // Before the wizard: without these it fails partway, after every question is answered.
  if (prereqs.some((s) => !s.ok)) {
    report(prereqs);
    warn(
      "Install what's missing (✗ above), then re-run `werkmeister machine setup`. Nothing was written.",
    );
    process.exit(1);
  }

  const interactive = Boolean(process.stdin.isTTY) && !assumeYes;
  if (interactive) {
    info("Werkmeister setup — press Ctrl-C at any prompt to abort without writing.");
  } else if (!process.stdin.isTTY && !assumeYes) {
    warn("Not a TTY — running non-interactively with defaults (same as --yes).");
  }

  const answers = await configureMachine(interactive);

  const steps = await runSetup({
    checkOnly: false,
    demo: answers.demo,
    registry: { k8sContext: answers.k8sContext },
    workspaceRepo: answers.workspaceRepo,
    repointWorkspaceOrigin: answers.repointWorkspaceOrigin,
    // A thunk, not a list: on a first run services.yaml does not exist yet, and
    // runSetup calls this only after its registry step has generated it.
    hostnames: resolveHostnames,
    skipSudo: answers.skipSudo,
    installTelepresence: answers.installTelepresence,
    optionalPlugins: answers.optionalPlugins,
    mapEditorSchemas: answers.mapEditorSchemas,
    installVscodeExtension: answers.installVscodeExtension,
    grantStandardsDir: answers.grantStandardsDir,
    installPrWatch: answers.installPrWatch,
    installDaemon: answers.installDaemon,
  });

  const failed = report([...prereqs, ...steps]);
  const warned = steps.filter((s) => !s.ok && s.optional).length;
  const pending = steps.filter((s) => s.pending).length;

  if (failed) {
    warn(`${failed} required prerequisite(s) could not be converged (✗ above).`);
    process.exit(1);
  }

  // Exit stays 0 so `--yes` in CI keeps working; the summary just must not claim success.
  if (pending) {
    warn(
      `Setup incomplete: ${pending} required step(s) skipped (⚠ above) — ` +
        "run `werkmeister machine setup` in a terminal to finish.",
    );
  } else if (warned) {
    success(
      `Machine is set up. ${warned} optional prerequisite(s) are unconfigured ` +
        "(⚠ above) — everything works without them.",
    );
  } else {
    success("Machine is set up.");
  }
  info(
    "Plugin updates apply to new Claude Code sessions only; open a new shell " +
      "(or `source ~/.zshenv`) for the exports to take effect.",
  );
}
