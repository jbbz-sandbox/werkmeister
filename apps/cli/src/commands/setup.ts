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
 *                     workspace repo on GitHub (`overrides.workspace_repo`)
 *   2. browser      — which browser `werkmeister feature open` launches (`overrides.browser`)
 *   3. ingress      — base domains + cert directory (`ingress:`)
 *   4. registry     — which checked-out repos this machine develops; demo clone; k8s context
 *   5. projects     — lists `projects:` (where workspaces take their issues from)
 *                     and offers `Add a project?` in a loop, the `project add` flow
 *   6. telepresence — OPTIONAL OSS client, via Homebrew on macOS, else a download to ~/.local/bin
 *   7. plugins      — OPTIONAL Claude Code plugins (superpowers), asked one by one
 *   8. editor       — OPTIONAL `yaml.schemas` entries in VS Code's user settings,
 *                     and the Werkmeister Workspaces extension the package ships
 *   9. standards    — OPTIONAL Claude Code read access to the standards dir
 *  10. pr watch     — OPTIONAL launchd agent / crontab line running `pr watch` every 10 minutes
 *
 * then writes the config (including `werkmeister` tab completion in ~/.zshrc) and
 * converges the machine (werkmeister-core/machine_setup):
 * seeding the `~/.werkmeister` registry files (or migrating them up from a legacy
 * `infra/config/` checkout), the werkmeister plugin, the
 * companion workspace repo checkout, the TLS certificate covering every
 * routed hostname, and the four optional prerequisites above. Last, when a repo
 * names a github-ingest broker and this machine has no sign-in, it offers one (SW-1454).
 *
 * Every step is idempotent, so re-running after adding a service or changing a
 * domain converges just what changed. Nothing else is written before the last
 * question is answered: only a project added in section 5 is saved as it is added.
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
import { ProjectError } from "werkmeister-core/issue_tracker";
import {
  checkPrerequisites,
  claudeStandardsDirState,
  claudeUserSettingsPath,
  editorSchemaState,
  githubUser,
  installedHarnesses,
  OLD_RECORD_CLONE,
  OPTIONAL_PLUGINS,
  originMismatch,
  prWatchScheduleState,
  recordCheckout,
  recordRepoSlug,
  runSetup,
  type Step,
  vscodeExtensionState,
  vscodeSettingsPath,
  workspaceRepoUrl,
} from "werkmeister-core/machine_setup";
import { PROJECTS_UP_TO_DATE, projectsStep } from "werkmeister-core/migrate";
import { incompleteNames, loadProjects, projectScope } from "werkmeister-core/projects";
import {
  disabledRepos,
  discoverFragments,
  FRAGMENT_REL,
  inheritedK8sContext,
} from "werkmeister-core/registry_sync";
import { rootWorkspaceState } from "werkmeister-core/root_workspace";
import { getKubeContext } from "werkmeister-core/sdk";
import { installMethod } from "werkmeister-core/telepresence";
import { Colors, getSandboxRoot, info, success, warn } from "../lib/config.js";
import { confirm, prompt, promptOne, runWizard } from "../lib/wizard.js";
import { commit, remember, withBack } from "../lib/wizard_back.js";
import { pickWorkspaceRepo } from "../lib/workspace_repo_pick.js";
import { offerSignIn } from "./ingest_login.js";
import { interactiveAdd } from "./project.js";

function heading(text: string): void {
  console.log(`\n${Colors.BOLD}${text}${Colors.RESET}`);
}

/** What the wizard collected, handed to `runSetup` as options. */
interface Answers {
  /** False when the projects migration failed: its ✗ line is printed, and setup exits 1 at the end. */
  projectsOk: boolean;
  workspaceRepo: string;
  repointWorkspaceOrigin: boolean;
  demo: boolean;
  k8sContext: string;
  /** Section 4's repo list; undefined when nothing was asked, which leaves the machine's list alone. */
  repos?: { shown: string[]; off: string[] };
  installTelepresence: boolean;
  optionalPlugins: string[];
  mapEditorSchemas: boolean;
  installVscodeExtension: boolean;
  grantStandardsDir: boolean;
  installPrWatch: boolean;
  installDaemon: boolean;
  addRootBlock: boolean;
  skipSudo: boolean;
}

/**
 * Collect config answers and persist `~/.werkmeister/config.yaml` + its projections.
 *
 * Returns the setup-step answers that are NOT stored in the YAML (one-shot
 * choices like "seed the demo registry" or "install telepresence").
 */
async function configureMachine(interactive: boolean): Promise<Answers> {
  // Before the read below: the old machine tracker becomes projects, so the wizard sees the result.
  const projects = projectsStep(false);
  if (projects.detail !== PROJECTS_UP_TO_DATE) {
    const mark = projects.ok ? `${Colors.GREEN}✓${Colors.RESET}` : `${Colors.RED}✗${Colors.RESET}`;
    console.log(`${mark} ${projects.label}: ${projects.detail}`);
  }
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

  // The repo whose worktrees become each workspace root. The question lists the
  // configured repo first, then the workspace repos the login and its orgs already
  // have, then a Create entry (confirmed) for an owner with none: a team shares
  // workspace configs by pointing every machine at the same repo. Service repos
  // need no owner here: each one's clone says where it lives.
  const resolvedGh: Record<string, string> = {};
  const currentRepo = gc.loadWorkspaceRepo(cfg);
  if (interactive) {
    if (!(await remember("github user", () => githubUser()))) {
      warn(
        "  `gh` could not name your GitHub account, so your workspace repos are not listed — " +
          "run `gh auth login` and re-run to pick from them, or type it by hand.",
      );
    }
    info(
      "The workspace repo hosts the per-workspace configs at the root of every feature " +
        "workspace — pick a shared one to share them with your team, or keep your own.",
    );
    resolvedGh.workspace_repo = await pickWorkspaceRepo({
      current: currentRepo,
      ask: async (spec, def) => {
        const answer: Record<string, string> = {};
        await runWizard([spec], answer, () => def);
        return answer[spec.key] ?? "";
      },
      confirm: (q, def) => confirm(`  ${q}`, def),
      say: warn,
    });
  } else {
    resolvedGh.workspace_repo = recordRepoSlug(expandUser(resolvedPaths.repos_root));
    info(`  workspace_repo: ${resolvedGh.workspace_repo || "(unset — `gh` named no user)"}`);
  }

  // SW-205: an existing clone keeps its old origin when workspace_repo changes.
  // Non-interactive runs leave it alone; the repo step then fails with the commands.
  // Only the old clone is offered: any other folder may be somebody's own project.
  const checkout = recordCheckout(
    expandUser(resolvedPaths.repos_root),
    resolvedGh.workspace_repo ?? "",
  );
  const staleOrigin =
    resolvedGh.workspace_repo &&
    path.basename(checkout) === OLD_RECORD_CLONE &&
    fs.existsSync(path.join(checkout, ".git"))
      ? originMismatch(checkout, workspaceRepoUrl(resolvedGh.workspace_repo))
      : null;
  const repointWorkspaceOrigin =
    interactive && staleOrigin
      ? await confirm(
          `  ${checkout}'s origin is ${staleOrigin}. Repoint it to ` +
            `${workspaceRepoUrl(resolvedGh.workspace_repo)} (keeping the old URL as a remote)?`,
          true,
        )
      : false;

  // Asked only where the default (Claude) can't work, and once: the answer is saved even when it is claude.
  let harness: string | undefined;
  const harnesses = cfg.harness
    ? []
    : await remember("installed harnesses", () => installedHarnesses());
  if (harnesses.length && !harnesses.includes("claude")) {
    if (interactive) {
      const answer: Record<string, string> = {};
      const choices = [...harnesses, "claude"];
      await runWizard(
        [
          {
            key: "harness",
            label: "Harness for calls with no workspace (refine, issue forms, detect --assist)",
            help: "Claude Code is not on PATH. New workspaces still start on Claude unless told otherwise.",
            acceptEmpty: false,
            pattern: `(${choices.join("|")})$`,
            choicesFn: () => choices,
          },
        ],
        answer,
        () => harnesses[0],
      );
      harness = answer.harness;
    } else {
      info(
        `Claude Code is not on PATH: set \`harness: ${harnesses[0]}\` in ~/.werkmeister/config.yaml ` +
          "to use it for calls with no workspace.",
      );
    }
  }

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
  const wasOff = disabledRepos(reposRoot);
  let on = fragments.filter((repo) => !wasOff.has(repo));
  if (fragments.length && interactive) {
    const picked = await promptOne(
      {
        key: "repos",
        label:
          "Repos this machine develops (an unticked repo's services and k8s forwards are left out)",
        multi: true,
        choices: fragments,
      },
      on.join(","),
    );
    on = fragments.filter((repo) => picked.split(",").includes(repo));
  }
  if (fragments.length) {
    info(
      `${servicesYaml} will be generated from ${on.length} repo fragment(s): ${on.join(", ") || "none"}.`,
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
  // Saying yes to the demo apps turns them on, even when an earlier run turned them off.
  const repos = {
    shown: [...(interactive ? fragments : []), ...(demo ? ["demo-services"] : [])],
    off: interactive ? fragments.filter((repo) => !on.includes(repo)) : [],
  };
  if (!fs.existsSync(gc.servicesLocalYamlPath()) && interactive) {
    k8sContext = await prompt(
      "Kube context for `werkmeister infra intercept` (services.local.yaml k8s_context)",
      k8sContext,
    );
  }

  // --- 5. projects --------------------------------------------------------
  // Unlike the rest, an added project is saved at once (`project add` checks its token live).
  heading("5. Projects");
  const listProjects = (): number => {
    const projects = loadProjects();
    for (const p of projects)
      info(`  ${p.name}  ${projectScope(p)}${p.default ? "  default" : ""}`);
    // An entry that does not parse (the incomplete main migration leaves, a shared project with no email) still counts.
    const incomplete = incompleteNames();
    for (const n of incomplete) info(`  ${n}  incomplete — run \`werkmeister project add ${n}\``);
    return projects.length + incomplete.length;
  };
  let projectCount = listProjects();
  if (!projectCount) info("Workspaces take their issues from a project; add at least one.");
  let added = false;
  while (interactive && (await confirm("  Add a project?", projectCount === 0, interactive))) {
    try {
      if (!(await commit("adding a project", interactiveAdd))) break;
      added = true;
    } catch (e) {
      if (!(e instanceof ProjectError)) throw e;
      warn(e.message);
    }
    projectCount = listProjects();
  }
  // The write below starts from cfg: take the projects just added, not the ones read before.
  if (added) cfg.projects = gc.load().projects;
  if (!projectCount)
    warn("no projects yet: workspaces need one; add it with `werkmeister project add`.");

  // --- 6. telepresence (optional) -----------------------------------------
  heading("6. Telepresence (optional)");
  info(
    "Only `werkmeister infra intercept` needs it — reroutes cluster traffic to a local container.",
  );
  const installTelepresence = await confirm(
    `  Install/upgrade the OSS client ${installMethod(process.platform) === "brew" ? "via Homebrew" : "by download to ~/.local/bin"} if it's missing or stale?`,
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
  const ext = await remember("vscode extension", () => vscodeExtensionState());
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

  // --- 11. Host daemon (macOS: launchd; Linux: a systemd user unit) -----------------
  // Default yes, --yes included: the VS Code extension and the SessionEnd stop
  // reach Docker only through it (SW-184).
  let installDaemon = false;
  if (process.platform === "darwin" || process.platform === "linux") {
    const manager = process.platform === "darwin" ? "launchd agent" : "systemd user unit";
    heading("11. Host daemon");
    info(
      `Runs the werkmeister daemon (the MCP server on port 3002) under a ${manager}, so it ` +
        "restarts if it dies. The VS Code extension and SessionEnd auto-stop talk to it.",
    );
    installDaemon = await confirm(`  Install the ${manager}?`, true, interactive);
  }

  // --- 12. Root workspace (SW-1227) --------------------------------------
  heading("12. Root workspace");
  const wsRoot = resolvedPaths.workspaces_root;
  const root = wsRoot ? rootWorkspaceState(expandUser(wsRoot)) : null;
  let addRootBlock = false;
  if (!root) {
    info("No paths.workspaces_root — skipping.");
  } else if (root.brokenMarkers) {
    warn(
      `${root.file}: markers broken (${root.brokenMarkers}) — fix them by hand; setup leaves it.`,
    );
  } else if (!root.exists || root.hasBlock) {
    info(`${root.file}: setup writes and refreshes the generated block.`);
  } else {
    info(
      `${root.file} is hand-written and has no werkmeister block. Setup changes nothing in it unless you say yes.`,
    );
    // Default no, and --yes never says yes: the file is the person's own (D3).
    addRootBlock =
      interactive &&
      (await confirm(
        `  Add the generated block at the top of ${root.file}? Your text stays below it, unchanged.`,
        false,
        interactive,
      ));
  }

  // --- write ---------------------------------------------------------------
  // Every section the wizard never asks about (projects, budget, models…) is carried across
  // as is: dropping one would be a silent data loss (SW-852).
  const newCfg: Record<string, any> = {
    ...cfg,
    version: 1,
    ...(harness ? { harness } : {}),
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
      // github_org is gone: each repo's origin names its owner.
      ...Object.fromEntries(
        Object.entries(cfg.overrides ?? {}).filter(([k]) => k !== "github_org"),
      ),
      browser: resolvedBrowser.browser,
      // Omitted rather than written empty when unresolvable, so a later run
      // (or `gh auth login`) can still supply them.
      ...(resolvedGh.workspace_repo ? { workspace_repo: resolvedGh.workspace_repo } : {}),
    },
  };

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
    projectsOk: projects.ok,
    workspaceRepo: resolvedGh.workspace_repo,
    repointWorkspaceOrigin,
    demo,
    k8sContext,
    repos: repos.shown.length ? repos : undefined,
    installTelepresence,
    optionalPlugins,
    mapEditorSchemas,
    installVscodeExtension,
    grantStandardsDir,
    installPrWatch,
    installDaemon,
    addRootBlock,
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
 * Telepresence, an unreachable companion repo, a project not signed in) is a warning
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
    info("Werkmeister setup. Esc goes back, Ctrl-C aborts without writing.");
  } else if (!process.stdin.isTTY && !assumeYes) {
    warn("Not a TTY — running non-interactively with defaults (same as --yes).");
  }

  const answers = await withBack(() => configureMachine(interactive));

  const steps = await runSetup({
    checkOnly: false,
    demo: answers.demo,
    registry: { k8sContext: answers.k8sContext, repos: answers.repos },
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
    addRootBlock: answers.addRootBlock,
  });

  const failed = report([...prereqs, ...steps]);
  const warned = steps.filter((s) => !s.ok && s.optional).length;
  const pending = steps.filter((s) => s.pending).length;

  if (failed) {
    warn(`${failed} required prerequisite(s) could not be converged (✗ above).`);
    process.exit(1);
  }
  if (!answers.projectsOk) {
    warn(
      "The projects migration failed (✗ near the top); the old settings are kept — fix it and re-run `werkmeister machine setup`.",
    );
    process.exit(1);
  }

  // After runSetup: on a first run the registry that names the broker did not exist before it.
  await offerSignIn(interactive, answers.installDaemon);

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
