/**
 * AGENTS.md / routing-table / werkmeister-context builders — extracted from
 * init-workspace per DEBT-03 (it was the largest file in the codebase,
 * mixing workspace discovery,
 * input resolution, interactive prompting, AGENTS.md generation, and compose
 * orchestration).
 *
 * This module owns pure string-rendering logic for the workspace-facing
 * markdown artifacts: the workspace `AGENTS.md`, its routing table, and
 * `.werkmeister/werkmeister-context.md`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
  containerTestCommand,
  hostAccess,
  seesHostPath,
  serviceNoTests,
  serviceTestCommand,
  type ValidationRow,
  validationRows,
  wrappedTestCommand,
} from "../../archetypes.js";
import { askAnything, NOT_ASKED } from "../../ask_anything.js";
import { cacheSource } from "../../build_caches.js";
import {
  type ArchetypeRegistry,
  baselineUpstream,
  type CacheRegistry,
  loadArchetypes,
  loadCaches,
  type ReposConfig,
  type ServiceEntry,
  type ServicesConfig,
} from "../../config.js";
import { ingressHostnames, loadFeatureRouters } from "../../feature_routing.js";
import { loadIngress } from "../../global_config.js";
import { issueLink } from "../../issue_tracker.js";
import { HOST_SCRIPT_RULE, HOST_SCRIPT_RULE_NO_PROBE } from "../../pr_rules.js";
import { standardsSource, standardsUrl } from "../../skill_gen.js";
import { getServicePort } from "../../slots.js";
import { exceptSuffix, universalStandards } from "../../standards.js";
import { renderIssueRef } from "../../strategies/issue_section.js";
import type { IssueRef } from "../../strategies/types.js";
import { repoDir, repoRel } from "../../workspace_layout.js";
import { DEFAULT_PLAN, type Phase, planFor, type WorkTypePlan } from "../../workspace_prompts.js";
import { hasPermissionProbe } from "../layout.js";

/**
 * The public hostname to point the reader at, and the cookie's domain scope.
 *
 * Derived from the ingress config + `feature_router:` blocks rather than
 * hardcoded: the routed host set is per-machine, so a literal would send every
 * workspace to a host that may not exist. Prefers a service this feature
 * actually runs, else any routed service. Returns null when nothing is routed
 * (or the config can't be read) so callers omit the URL instead of inventing one.
 * Derived from *servicesConfig*, the config `feature up` routes from, so a
 * branch fragment's pinned `hostname:` reaches both (SW-1452).
 */
export function resolveProxyHost(
  serviceNames: string[],
  servicesConfig: ServicesConfig,
): { host: string; domain: string } | null {
  try {
    const ingress = loadIngress();
    const routers = loadFeatureRouters(servicesConfig, ingress);
    const preferred = serviceNames.find((name) => routers[name]?.hostname);
    const host = preferred
      ? routers[preferred].hostname
      : Object.values(routers)
          .map((r) => r.hostname)
          .filter(Boolean)
          .sort()[0];
    if (!host) return null;
    return { host, domain: ingress.local_domain.replace(/^\.+/, "") };
  } catch {
    return null;
  }
}

function isDict(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// AGENTS.md generation
// ---------------------------------------------------------------------------

/**
 * Build the routing table for AGENTS.md.
 *
 * Per-repo routing rows are only emitted when `{repo}/CLAUDE.md` actually
 * exists — pointing at a file that isn't there is worse than no row at all.
 * Everything about the running feature (URL, cookie, ports, lifecycle, health
 * checks) is one row: it all lives in werkmeister-context.md.
 */
export function buildRoutingTable(
  repos: Array<[string, string]>,
  workspaceRoot: string,
  hasFeature: boolean,
): string {
  const rows: string[] = [];

  for (const [name] of repos) {
    let isFile = false;
    try {
      isFile = fs.statSync(path.join(repoDir(workspaceRoot, name), "CLAUDE.md")).isFile();
    } catch {
      /* missing — no row */
    }
    if (isFile) {
      rows.push(`| Working in ${name} | ${repoRel(workspaceRoot, name)}/CLAUDE.md |`);
    }
  }

  if (hasFeature) {
    rows.push(
      "| Running or validating the change — test commands, how to validate, ports, lifecycle | .werkmeister/werkmeister-context.md |",
    );
  }

  if (repos.length > 1) {
    rows.push("| Cross-repo contract change | .werkmeister/notes/ (`contract` notes) |");
  }

  rows.push(
    "| Open or create a PR (including `/create-pr`), merge, close out | .werkmeister/pr-rules.md |",
  );

  if (rows.length === 0) {
    return "";
  }

  return "| Task | Read |\n|------|------|\n" + rows.join("\n");
}

/** The Gate line for a plan — what must exist before the first source edit. */
function gateLine(plan: WorkTypePlan): string {
  if (plan.path === "spike") {
    return "No implement, review, or PR phase. Deliverable: `finding` notes. Anything built is throwaway.";
  }
  if (plan.gate === null) {
    return "Gate: none — `w9r-implement` loads the standards.";
  }
  if (plan.gate.status) {
    return (
      `Gate: no source edit until a \`${plan.gate.note}\` note in \`.werkmeister/notes/\` reads ` +
      `\`status: ${plan.gate.status}\`. Write it at the end of research, after the user approves ` +
      "the design; the flip *is* the approval — do not ask again."
    );
  }
  return `Gate: no source edit until a \`${plan.gate.note}\` note in \`.werkmeister/notes/\` names the root cause.`;
}

/**
 * Render the "Standards routing" block (jit-context-system.md §5.3).
 *
 * The compiled, inspectable projection of services.yaml `standards:` +
 * workspace.yml `standards_override` — the ICM Layer-1 table. The
 * `w9r-<key>-standard` skills it references are generated from
 * docs/standards/ and projected into the workspace's `.claude/skills/` by
 * init-workspace (`workspace_skills.ts`); `w9r-implement`/`w9r-research`/
 * `w9r-test`/`w9r-review` are the phase-entry skills that read this table (docs/jit-context-system.md §5.2 — the
 * AGENTS.md-table → entry-skill chain is the measured 15/15 PREVENTIVE
 * mechanism). *workType* selects which By-phase rows render and adds the Work type / Gate lines; an empty or unknown type renders all five rows and no gate (`DEFAULT_PLAN`).
 */
export function buildStandardsRoutingSection(
  active: string[],
  modules: Record<string, Record<string, any>>,
  repoNames: string[],
  workType: string = "",
  exceptRepos: Record<string, string[]> = {},
): string {
  const universal = universalStandards(modules).filter((k) => active.includes(k));
  const rows: string[] = [];
  for (const key of active) {
    const meta = modules[key] ?? {};
    let loadsOn: string;
    if (universal.includes(key)) {
      loadsOn = "any code edit";
    } else {
      loadsOn = ((meta["applies_to"] || []) as string[]).map((g) => `\`${g}\``).join(", ") || "—";
    }
    rows.push(`| ${key} | \`w9r-${key}-standard\` | ${loadsOn}${exceptSuffix(exceptRepos[key])} |`);
  }

  const reposLabel = repoNames.length > 0 ? repoNames.join(", ") : "none discovered";

  // Points at the standards tree itself, wherever `overrides.standards_dir`
  // resolves to — the old link named this repo's code-style-guide.md, a thin
  // index that only routes onward to that tree. Omitted when underivable
  // rather than guessed (see skill_gen.standardsSource).
  const treeUrl = standardsUrl(standardsSource(), "", "tree");
  const sourceLine = treeUrl ? `\n> Module source: ${treeUrl}` : "";

  // Named from the active universal set rather than spelled out: an org whose
  // base is not comments+engineering, or a repo that opted out of one, would
  // otherwise read an instruction listing skills its workspace does not have. `w9r-ponytail` is a
  // vendored entry skill, not a standard, so it stays literal.
  const universalSkills = ["`w9r-ponytail`", ...universal.map((k) => `\`w9r-${k}-standard\``)].join(
    " + ",
  );

  const plan = planFor(workType);
  const phaseRows: Record<Phase, string> = {
    research:
      "| research / planning | `w9r-research` | nothing — spawns the read-only `w9r-researcher` agent |",
    implement: `| implementing (before the first code edit) | \`w9r-implement\` | universal base (${universalSkills}) + rows matching the files you edit |`,
    test: "| testing | `w9r-test` | nothing — spawns the matching `w9r-tester-<archetype>` agent(s) |",
    review:
      "| review (before reading any diff or PR) | `w9r-review` | the standards covering files in the diff |",
    pr: "| PR / finishing | `w9r-pr` | `.werkmeister/pr-rules.md` — PRs open only via `werkmeister pr open` |",
  };
  const workTypeBlock =
    plan === DEFAULT_PLAN
      ? ""
      : `**Work type:** ${workType.trim().toLowerCase()} (${plan.path} path) — phases: ` +
        `${plan.phases.join(" → ")}.\n${gateLine(plan)}\n\n`;

  return `## Standards routing

> Compiled from services.yaml + .werkmeister/workspace.yml (\`standards_override\`) — regenerated by \`werkmeister workspace init\`. Do not hand-edit.${sourceLine}

**Active in this workspace** (repos: ${reposLabel}):

| Standard | Skill | Loads on |
|----------|-------|----------|
${rows.join("\n")}

${workTypeBlock}**By phase** — invoke the entry skill before starting the phase:

| Phase | Invoke first | Loads |
|-------|--------------|-------|
${plan.phases.map((p) => phaseRows[p]).join("\n")}

`;
}

/** Render the workspace AGENTS.md content. */
export function buildClaudeMd(
  workspaceName: string,
  workspaceRoot: string,
  repos: Array<[string, string]>,
  task: string,
  meta: Record<string, string>,
  standardsSection: string | null = null,
  issue: IssueRef | null = null,
  questionTool?: string,
): string {
  const layoutLines = repos
    .map(([name, branch]) => `- ${repoRel(workspaceRoot, name)}/ — branch: ${branch}`)
    .join("\n");

  const hasFeature = Boolean((meta["FEATURE"] ?? "").trim());
  const routingTable = buildRoutingTable(repos, workspaceRoot, hasFeature);
  const routingSection = routingTable
    ? `\n## Routing\n\n${routingTable}\n\n## Context Budget\n\n` +
      "Load only what the routing table points to for your current task. " +
      "Target: ≤ 3 context files per step unless a repo's CLAUDE.md explicitly requires more.\n"
    : "";

  const repoCount = repos.length;
  const layoutHeader =
    repoCount > 1
      ? "This is a multi-repo workspace. Repositories:"
      : "This is a single-repo workspace. Repository:";

  // Notes — a generated pointer to the durable .werkmeister/notes/ store
  // (jit-context-system.md §5.3: this file is a compiled projection
  // and holds no handoff state, so regen loses nothing). Multi-repo
  // workspaces get the cross-repo contract-note rule folded into the
  // pointer text; single-repo workspaces don't need the coordination rubric.
  const contractRule =
    repoCount > 1
      ? "\nRecord contract changes (API schema, shared types, event contracts) as " +
        "`contract` notes **before** switching repos; read them when entering the " +
        "receiving repo.\n"
      : "";
  const notesSection = `## Notes

Working notes live in [.werkmeister/notes/](.werkmeister/notes/) — \`NNN-<type>-<slug>.md\`. Types and rules: docs/notes-conventions.md in the werkmeister repo.

Read relevant notes first; skip \`status: superseded\`. \`decision\` notes are binding and override task-level instincts — on conflict, raise it to the user rather than picking a side.
${contractRule}`;

  // Current Task — the workspace's issue inlined when available. The
  // task description, when provided, fills the "what + why" body; otherwise an
  // HTML comment prompts the developer to write a 1-2 sentence "what + why"
  // rather than leaving the workspace context with only the task title.
  const link = issue ? null : issueLink(meta);
  const currentTaskLine = !link
    ? task
    : link[1]
      ? `${task} — [${link[0]}](${link[1]})`
      : `${task} — ${link[0]}`;
  const description = (meta["DESCRIPTION"] ?? "").trim();
  const taskBody = description
    ? description
    : "<!-- Replace this comment with 1-2 sentences describing what this " +
      "feature does and the user-visible outcome. -->";
  const currentTaskSection = `## Current Task\n\n${currentTaskLine}\n\n${taskBody}\n${issue ? `\n${renderIssueRef(issue)}` : ""}`;

  // Code Standards — the compiled "Standards routing" block when the caller
  // resolved one (repo-scoped JIT loading, docs/jit-context-system.md §5.3);
  // otherwise point at the standards tree itself. No tree URL means no
  // checkout to name, so the fallback states the rule and stops.
  let codeStandardsSection: string;
  if (standardsSection !== null) {
    codeStandardsSection = standardsSection;
  } else {
    const treeUrl = standardsUrl(standardsSource(), "", "tree");
    codeStandardsSection =
      "## Code Standards\n\n" +
      "Follow the canonical cross-repo code standards (comment rubric, per-repo " +
      "quirks)" +
      (treeUrl ? `: ${treeUrl}` : ".") +
      "\n\n";
  }

  const askSection = questionTool
    ? `\n## Asking the person\n\n${askAnything(questionTool)}. ${NOT_ASKED}\n`
    : "";

  return `# Workspace: ${workspaceName}

${currentTaskSection}
## Layout

${layoutHeader}

${layoutLines}
${routingSection}
${codeStandardsSection}${notesSection}${askSection}
## Issues

Hit a bug, or need to log a feature or task, in the \`werkmeister\` tool or a repo's code? If this workspace's changes caused a bug, fix it here; otherwise file an issue (bug | feature | task) where it belongs (the werkmeister repo, or the project's issue tracker) and report the URL. Rules, labels and templates: [.werkmeister/issues-report.md](.werkmeister/issues-report.md).
`;
}

// ---------------------------------------------------------------------------
// werkmeister-context.md generation
// ---------------------------------------------------------------------------

// SW-769: wrap where the real ~/.werkmeister is at risk, but only if the container sees <ws> (a docker.sock-only one would exit 127).
const withTempHome = (entry: ServiceEntry | undefined, tempHome: string) =>
  tempHome && hostAccess(entry) && seesHostPath(entry, tempHome) ? tempHome : "";

function testCommandLine(
  feature: string,
  svc: string,
  servicesConfig: ServicesConfig,
  archetypes: ArchetypeRegistry,
  lint?: string,
  tempHome = "",
): string {
  const cmd = serviceTestCommand(svc, servicesConfig[svc], archetypes);
  const noTests = serviceNoTests(servicesConfig[svc]);
  if (noTests) return `- \`${svc}\`: no tests (registry: ${noTests})`;
  return cmd
    ? `- \`${svc}\`: \`${containerTestCommand(feature, svc, lint ? `${lint} && ${cmd}` : cmd, withTempHome(servicesConfig[svc], tempHome), servicesConfig[svc]?.["cpus"])}\``
    : `- \`${svc}\`: no test command registered (add \`test:\` to its registry entry)`;
}

/** SW-720: in sw-700 host `node`, a compound line and `docker exec … node <script>` were each denied before this form ran. */
const PROBE_FORM = (tempHome: string) =>
  `A one-off probe is a \`node --test\` file, run as \`${tempHome} --no-wait node --test <file>\` (in the service's container, after its \`docker exec -w <dir> <container>\`, when the host has no node_modules); never host \`node <script>\`, a compound shell line or \`docker exec … node <script>\`. That form, with no \`--cwd\` (pass the file's path instead), is never pre-approved, since it runs any file (SW-510): it prompts, or in auto mode the classifier decides each run; with \`--cwd\` it matches no rule and auto mode denies it (SW-652). A probe that writes under \`~/.werkmeister\` or runs the CLI starts with a load-time guard, \`if (process.env.WERKMEISTER_TEMP_HOME !== process.env.HOME) throw new Error("run me through with-temp-home")\`, never a \`test()\` check: node:test runs the other tests after a failed one (SW-1049). Put the guard first and load everything else after it with \`await import()\`, the repo's test helpers above all: static imports run before the module body, so a helper that re-points HOME when it loads trips the guard (SW-1339). That guard is for a one-off probe run directly through \`with-temp-home\`, never for a test file in the repo: the repo's suite sets its own temp HOME (the service's Validation text says how), and the runner may not pass \`WERKMEISTER_TEMP_HOME\` through, so the guard fails the file there (SW-1103).`;

// SW-765: sw-753's spec planned to delete turbo cache entries, not knowing the cache is one volume every workspace shares.
function sharedCachesLine(caches: CacheRegistry): string {
  const entries = Object.entries(caches);
  if (!entries.length) return "";
  const list = entries.map(([key, cache]) => {
    const src = cacheSource(key, cache);
    const where = src.kind === "volume" ? `volume \`${src.name}\`` : `host dir \`${src.name}\``;
    const env = Object.entries(cache.env ?? {}).map(([k, v]) => `\`${k}=${v}\``);
    return `\`${key}\` at \`${cache.path}\` (${[...env, where].join(", ")})`;
  });
  return `\nShared caches, mounted by every workspace on this machine: never delete from them (\`werkmeister cache prune\` evicts for every workspace, so it is the person's call). ${list.join("; ")}.\n`;
}

/**
 * Render .werkmeister/werkmeister-context.md — how to validate, then (when they apply)
 * ports, service topology, lifecycle commands, health checks.
 *
 * `candidates` is the workspace's services (selected, else its repos'); routing
 * and Caddy sections appear only for those with a URL. A null `slot` (none free
 * yet) renders the ports as pending; everything else is slot-free (SW-1155).
 */
export function buildSandboxContextMd(
  feature: string,
  slot: number | null,
  portStart: number | null,
  portEnd: number | null,
  localServices: string[],
  servicesConfig: ServicesConfig,
  testPath = "",
  archetypes: ArchetypeRegistry | null = null,
  candidates: string[] = localServices,
  autoStop = false,
  tempHome = "",
  reposConfig: ReposConfig = {},
  caches: CacheRegistry = loadCaches(),
  workspaceRoot = "",
): string {
  // Routed hosts come from the ingress config + `feature_router:` blocks — the
  // same source Caddy's site blocks are generated from — so this file can never
  // name a host the proxy doesn't actually terminate.
  let routedHosts: string[] = [];
  // Hosts with no remote upstream: Caddy routes them only while a feature runs the
  // service (what buildHostRouters skips otherwise), so they reset TLS when idle.
  const localOnlyHosts = new Set<string>();
  try {
    routedHosts = ingressHostnames(servicesConfig);
    for (const r of Object.values(loadFeatureRouters(servicesConfig))) {
      if (r.hostname && !r.remoteUpstream) {
        localOnlyHosts.add(r.hostname);
      }
    }
  } catch {
    routedHosts = [];
  }
  const LOCAL_ONLY_NOTE = "answers only while a feature runs its service";
  const routingHostList = routedHosts.length
    ? `These hosts are routed through Caddy:\n\n` +
      routedHosts
        .map(
          (host) =>
            `- \`https://${host}\`${localOnlyHosts.has(host) ? ` — ${LOCAL_ONLY_NOTE}` : ""}`,
        )
        .join("\n")
    : "No services declare a `feature_router:` block, so Caddy terminates no public hosts for this workspace.";

  // Health checks are per workspace: only the hosts of services this feature
  // runs locally. The routed-host list below stays machine-wide — it describes
  // what Caddy terminates, which is a fact about the proxy, not the feature.
  let localHosts: string[] = [];
  let urlHosts: string[] = [];
  let urlServices = new Set<string>();
  try {
    const routers = loadFeatureRouters(servicesConfig);
    const hostsOf = (svcs: string[]) =>
      svcs
        .map((svc) => routers[svc]?.hostname)
        .filter((h): h is string => Boolean(h))
        .sort();
    localHosts = hostsOf(localServices);
    urlHosts = hostsOf(candidates);
    urlServices = new Set(candidates.filter((svc) => routers[svc]?.hostname));
  } catch {
    localHosts = [];
  }
  // A service is URL-addressed when it has a feature_router host; only those get
  // Caddy/cookie routing. The rest are validated by their test/validate guidance.
  const hasLocal = localServices.length > 0;
  const hasUrl = urlServices.size > 0;
  // SW-219: the gate's lint joins the test command, so the implement stage that runs it catches a format error.
  const lintOf = (repo: string) => reposConfig[repo]?.lint;
  const testCell = (r: ValidationRow) => {
    if (!r.test) return "—";
    return `\`${wrappedTestCommand(tempHome, r.test, lintOf(r.repo), r.repo, workspaceRoot)}\``;
  };
  // SW-705: the gate tests every service a change reaches, so the table lists the candidates' whole repos.
  // Each service's own `repo:`, not repos.<repo>.services: only registry sync fills that list.
  const repoOf = (s: string) => (isDict(servicesConfig[s]) ? servicesConfig[s]["repo"] : undefined);
  const repos = new Set(candidates.map(repoOf).filter(Boolean));
  const repoServices = Object.keys(servicesConfig).filter((s) => repos.has(repoOf(s)));
  const rows = validationRows(
    [...candidates, ...repoServices],
    servicesConfig,
    archetypes,
    urlServices,
  );
  const extraRows = rows.some((r) => !candidates.includes(r.service));
  // SW-646: contracts name no repo's toolchain; they send the agent here for the repo's own commands.
  const repoCommands = [...new Set(rows.map((r) => r.repo))]
    .map((repo) => {
      const { format, lint, release_check, ship } = reposConfig[repo] ?? {};
      const lines = [
        // SW-1238: the lint chain on its own, so a run checks it before the gate without the full test row.
        lint &&
          `- Lint: \`${lint}\` — the PR gate's lint row, the \`<lint> &&\` head of each test command above; run it the way they run (in the service's container when its Validation text says so), as one \`sh -c '…'\` under \`with-temp-home\`, so every \`&&\` part gets the temp HOME`,
        format &&
          `- Format: \`${format}\` — ${format.includes("{files}") ? "`{files}` replaced with the files you touched" : "run as written, from the repo root"}`,
        ship === "tag" &&
          release_check &&
          `- Release check: \`${release_check}\` — the PR gate's release row; commit the release entry it looks for`,
      ].filter(Boolean);
      return lines.length ? `\n\nRepo commands for ${repo}:\n${lines.join("\n")}` : "";
    })
    .join("");
  const linted = rows.some((r) => r.test && lintOf(r.repo));
  const validationTable =
    "| Service | Repo | Path in repo | Test command | Validation |\n" +
    "|---------|------|--------------|--------------|------------|\n" +
    rows
      .map(
        (r) => `| \`${r.service}\` | ${r.repo} | \`${r.path}\` | ${testCell(r)} | ${r.validate} |`,
      )
      .join("\n");

  const k8sPort = (svc: string): number | null => {
    // k8s-forwards container listen-port; single source is services.yaml.
    const svcDef = servicesConfig[svc] ?? {};
    if (
      isDict(svcDef) &&
      svcDef["k8s_forward_port"] !== null &&
      svcDef["k8s_forward_port"] !== undefined
    ) {
      return Number(svcDef["k8s_forward_port"]);
    }
    return null;
  };

  // Unified service table — one row per service, sorted local-first then alpha.
  // Replaces the previous three-way split (Local Services / k8s Port-Forwarded /
  // Service Discovery URLs) which described the same services three different ways.
  const serviceRows: string[] = [];
  let firstLocalHostPort: number | null = null;
  for (const svc of [...localServices].sort()) {
    const svcDef = servicesConfig[svc] ?? {};
    if (!isDict(svcDef)) {
      continue;
    }
    const offset = svcDef["port_offset"] ?? 0;
    const hostPort = slot === null ? null : getServicePort(slot, offset);
    if (firstLocalHostPort === null && hostPort !== null && urlServices.has(svc)) {
      firstLocalHostPort = hostPort;
    }
    const internalPort = svcDef["internal_port"] ?? 3000;
    const envVar = `${svc.toUpperCase().replace(/-/g, "_")}_URL`;
    serviceRows.push(
      `| \`${svc}\` | local | \`${svcDef["path"] ?? "."}\` | \`${feature}-${svc}\` | ${hostPort ?? "pending"} | \`${envVar}=http://${svc}:${internalPort}\` |`,
    );
  }
  for (const svc of Object.keys(servicesConfig).sort()) {
    if (localServices.includes(svc)) {
      continue;
    }
    // Local containers get every k8s service's URL injected, so their table keeps
    // them all. With none running, only the workspace's own services are relevant.
    if (!hasLocal && !candidates.includes(svc)) {
      continue;
    }
    const svcDef = servicesConfig[svc] ?? {};
    if (!isDict(svcDef)) {
      continue;
    }
    const envVar = `${svc.toUpperCase().replace(/-/g, "_")}_URL`;
    const baseline = baselineUpstream(svc, svcDef);
    if (baseline) {
      serviceRows.push(
        `| \`${svc}\` | baseline | \`${svcDef["path"] ?? "."}\` | — | — | \`${envVar}=http://${baseline.host}:${baseline.port}\` |`,
      );
      continue;
    }
    const port = k8sPort(svc);
    if (!port) {
      continue;
    }
    serviceRows.push(
      `| \`${svc}\` | k8s | \`${svcDef["path"] ?? "."}\` | — | — | \`${envVar}=http://k8s-forwards:${port}\` |`,
    );
  }

  let servicesTable: string;
  if (serviceRows.length > 0) {
    servicesTable =
      "| Service | Location | Path in repo | Container | Host Port | In-cluster URL (env var) |\n" +
      "|---------|----------|--------------|-----------|-----------|--------------------------|\n" +
      serviceRows.join("\n");
  } else {
    servicesTable = "_No services configured._";
  }

  // Container commands — show the naming pattern once instead of repeating
  // `docker logs {feature}-{svc} -f` for every service.
  let containerCommandsBlock: string;
  if (localServices.length > 0) {
    const svcs = [...localServices].sort();
    // SW-688: the in-container line carries the repo's lint too, as the host line does (SW-219).
    const svcLint = svcs.map((s) => lintOf(String(servicesConfig[s]?.["repo"] ?? "")));
    const containerList = svcs.map((s) => `\`${feature}-${s}\``).join(", ");
    const sampleSvc = svcs[0];
    containerCommandsBlock = `### Container Commands

Container naming pattern: \`${feature}-<service>\` — ${containerList}

\`\`\`bash
docker logs <container> -f         # follow logs
docker logs <container> --tail 50  # last 50 lines
docker exec -it <container> sh     # shell in

# Or via compose (run from workspace root):
docker compose ps
docker compose logs -f ${sampleSvc}
docker compose restart ${sampleSvc}
\`\`\`

### Test commands

The registry's \`test:\` for each service (or its archetype's), run in its container — the worktree is mounted at \`/app\` with its \`node_modules\`; the host checkout has none. The pre-PR gate runs these (\`werkmeister pr gate\`). Stopping a background \`docker exec\` run (TaskStop, Ctrl-C) ends only the client: the run goes on in the container, since \`docker exec\` without \`-t\` forwards no signal (SW-968). End it there before a rerun, so two runs don't race on one container: find the wrapper's pid with \`docker exec <container> ps -eo pid,etime,args\`, then \`docker exec <container> kill -TERM -- -<pid>\` (the wrapper leads its process group, so this ends everything under it). A run that ends with exit 137 and a log that stops mid-step, without the wrapper's closing \`exit <n>\` line, was killed with its container (a restart, a recreate, an out-of-memory kill), not failed: check the container's uptime in \`docker ps\`, start it again if it is down, then rerun (SW-995). Each line runs in the container it names, sized for that row: another container of the repo runs it too, slower (a 1-CPU one took 16 min for a 4-min row); a line that sets \`WERKMEISTER_ROW\` warns there (SW-1202).${
      svcLint.some(Boolean)
        ? " A line starting with `<lint> &&` first runs the repo's lint, the PR gate's lint row, so a `docs:check` or format failure shows here, before the tests, and not first at the gate."
        : ""
    }

${svcs.map((s, i) => testCommandLine(feature, s, servicesConfig, archetypes ?? loadArchetypes(), svcLint[i], tempHome)).join("\n")}
${sharedCachesLine(caches)}
`;
  } else {
    containerCommandsBlock = "";
  }

  // Quick health checks — direct-to-localhost line must hit a real local
  // service port, not `port_start` (the slot base) where nothing listens.
  let healthChecks: string;
  const noteFor = (host: string) =>
    localOnlyHosts.has(host) ? `# ${host} ${LOCAL_ONLY_NOTE}\n` : "";
  if (firstLocalHostPort !== null) {
    const directCheck =
      "# Direct to a local service (bypass Caddy — isolates routing vs app issues):\n" +
      'curl -s -o /dev/null -w "HTTP %{http_code} | Size: %{size_download}\\n" ' +
      `"http://localhost:${firstLocalHostPort}/"\n\n`;
    const proxyCheck = localHosts.length
      ? "# Through Caddy (verifies full proxy routing):\n" +
        localHosts
          .map(
            (host) =>
              noteFor(host) +
              `curl -sk -b "X-Feature=${feature}" -o /dev/null -w "HTTP %{http_code} | Size: %{size_download}\\n" ` +
              `"https://${host}/"\n`,
          )
          .join("") +
        "\n"
      : "";
    const statusCheck =
      "# Container status:\n" +
      `docker ps --format "table {{.Names}}\\t{{.Status}}\\t{{.Ports}}" | grep ${feature}`;
    healthChecks = proxyCheck + directCheck + statusCheck;
  } else if (hasLocal) {
    healthChecks =
      "# Container status:\n" +
      `docker ps --format "table {{.Names}}\\t{{.Status}}\\t{{.Ports}}" | grep ${feature}`;
  } else {
    healthChecks =
      "# Through Caddy (all traffic routes to k8s):\n" +
      urlHosts
        .map(
          (host) =>
            noteFor(host) +
            'curl -sk -o /dev/null -w "HTTP %{http_code} | Size: %{size_download}\\n" ' +
            `"https://${host}/"\n`,
        )
        .join("")
        .trimEnd();
  }

  // The feature URL + routing cookie snippet CLAUDE.md used to carry — prefers
  // a host this feature actually runs, else falls back to any routed host.
  const proxy = resolveProxyHost(localServices, servicesConfig);
  const featureBlock = proxy
    ? `
**Feature URL:** https://${proxy.host}/${testPath.replace(/^\/+/, "")}

Set the routing cookie in the browser (DevTools console):

\`\`\`js
document.cookie = "X-Feature=${feature}; domain=.${proxy.domain}; path=/; SameSite=Lax";
\`\`\`

or visit https://${proxy.host}/__werkmeister and select \`${feature}\` — the selector is served on every routed host and the cookie applies to each host sharing the base domain.
`
    : "";

  const onDemand = candidates.filter((s) => !localServices.includes(s)).sort();
  const validateBlock = `## How to validate

How to exercise a change to each service in this workspace.${
    extraRows
      ? " The table also lists the other services in this workspace's repos: the PR gate tests each service a change reaches, the workspace's own or not."
      : ""
  }${
    onDemand.length
      ? ` A plain \`werkmeister feature up\` skips the on-demand ones, ${onDemand.map((s) => `\`${s}\``).join(", ")}: start one with \`werkmeister feature up --service <name>\`.`
      : ""
  }${
    tempHome
      ? ` Each test command runs through \`.werkmeister/bin/with-temp-home\`, which gives it a fresh temporary HOME and deletes it on exit: never hand-roll \`HOME=…\`. Start every exercise command with the script itself, never with env assignments or a \`cd\`, so one permission rule matches it: \`${tempHome} --cwd <worktree> <test command>\`. Its \`--cwd <worktree>\` runs the command from that service's worktree, whatever the shell's cwd, so it works from the workspace root too (SW-652). A command that needs an env var takes it after the script (\`${tempHome} env WERKMEISTER_ROOT=… <cmd>\`); no rule pre-approves that form, so it asks. Put \`--no-wait\` first (\`${tempHome} --no-wait <cmd>\`) to skip its host-load and free-memory wait; the allow rules below cover that form too. That wait lasts up to 90 s; if load or memory is still over its limit then, the script exits 75 without running the command (retry later). It prints only on stderr, so a foreground call shows nothing until it ends and its only child is \`werkmeister internal wait-load\`: that is the wait, not a hang. The allow rule that covers them is \`Bash(${tempHome} --cwd <worktree> <test command>:*)\` for each test command below: run those for a test without a prompt. A test command of more than one command (an \`&&\` chain, a \`{ …; }\` group, \`||\`, \`;\` or a pipe) is shown as \`${tempHome} --cwd <worktree> sh -c '…'\`, so every part runs under the temp HOME, and its rule allows that exact line: run it as shown, with no extra arguments. ${PROBE_FORM(tempHome)} The script alone is never allowed either, since it runs any command. The temp HOME only keeps a run from writing to the real one by accident; it is not an isolation boundary. A pre-approved test command or built CLI still runs whatever the worktree holds, a test written in this run included, and that code can reach absolute paths, the caller's env, the network, docker and gh (SW-522).`
      : ""
  }${
    linted
      ? " A test command starting with `<lint> &&` first runs the repo's lint, the same command the PR gate's lint row runs, so a format error fails here, before the tests, and not first at `werkmeister pr open`."
      : ""
  } ${hasPermissionProbe(workspaceRoot) ? HOST_SCRIPT_RULE : HOST_SCRIPT_RULE_NO_PROBE}

${validationTable}${repoCommands}

`;
  const slotBlock = !hasLocal
    ? ""
    : slot === null
      ? `## Slot & Port Range

- **Slot:** pending: no feature slot was free, so \`compose.yml\` is not written yet and the host ports above are pending. \`werkmeister feature up\` allocates one once a slot frees and rewrites this file with the ports; no \`werkmeister workspace init\` rerun is needed.

`
      : `## Slot & Port Range

- **Slot:** ${slot}
- **Port range:** ${portStart}–${portEnd}

`;
  const lifecycleBlock = hasLocal
    ? `## Container Lifecycle

Run from anywhere in the workspace — \`werkmeister\` reads \`FEATURE\` from \`.env\` at the workspace root.

\`\`\`bash
werkmeister feature up          # start containers + configure Caddy proxy
werkmeister feature stop        # stop (slot preserved, fast resume)
werkmeister feature restart     # restart all containers
werkmeister feature down        # tear down + release slot
werkmeister feature down -v     # tear down + remove volumes (node_modules, caches)
\`\`\`
${
  autoStop
    ? `
**Auto-stop is on** (\`auto_stop: true\` in \`.werkmeister/workspace.yml\`): when a Claude session here ends, no other session is open in this workspace and no PR gate runs, a SessionEnd hook runs \`werkmeister internal session-end\`, which stops this feature's containers (slot and volumes kept — \`werkmeister feature up\` resumes). Shared infra is never stopped.
`
    : ""
}
> **Fallback:** If \`werkmeister\` CLI is unavailable, \`docker compose up -d --build\` / \`docker compose down\` from the workspace root works equivalently. Prefer \`werkmeister\` — it also manages slot allocation and Caddy proxy regeneration.

`
    : "";
  const servicesBlock =
    hasLocal || serviceRows.length > 0
      ? `## Services

Every container gets each service's URL injected as an env var (the last column). Local services resolve to the Docker DNS alias on the per-feature network; baseline services resolve to their \`baseline_upstream\`; k8s-forwarded services resolve via the shared \`k8s-forwards\` container.

${servicesTable}

`
      : "";
  const resetNote = [...localHosts, ...urlHosts].some((h) => localOnlyHosts.has(h))
    ? "If every host resets TLS (curl exit 35) while `w9r-caddy` is healthy, check `~/.werkmeister/infra/proxy/features.json` first: `[]` means nothing is routed and it is not an outage.\n\n"
    : "";
  const healthBlock =
    hasUrl || hasLocal
      ? `## Quick Health Checks

${resetNote}\`\`\`bash
${healthChecks}
\`\`\`

`
      : "";
  const proxyBlock = hasUrl
    ? `## Proxy Routing

${routingHostList}

Set \`X-Feature=${feature}\` (cookie or header) to route to this workspace's local containers; otherwise traffic falls through to the k8s port-forwards.
${featureBlock}
`
    : "";
  const troubleshootingBlock =
    hasUrl || hasLocal
      ? `## Troubleshooting

${
  hasUrl
    ? `### Feature missing from \`/__werkmeister\` selector

The dropdown is populated from \`~/.werkmeister/infra/proxy/features.json\` (a static file served by Caddy), which is regenerated alongside the Caddyfile. It can drift from the live container labels (\`com.werkmeister.feature\` — the source of truth) if a slot is allocated without a proxy regen.

Diagnose — compare what's labeled vs. what the UI shows:
\`\`\`bash
docker ps -a --filter label=com.werkmeister.feature   --format '{{ .Label "com.werkmeister.feature" }}' | sort -u
jq '[.[].name]' "$HOME/.werkmeister/infra/proxy/features.json"
\`\`\`

Resync:
\`\`\`bash
werkmeister infra proxy-reload      # regenerates Caddyfile + features.json, reloads Caddy
\`\`\`

### Caddy returns \`content-length: 0\` but direct service hit works

Caddy routing issue, not an app issue. Try \`werkmeister infra proxy-reload\` first; if Caddy is still misrouting, check \`docker logs w9r-caddy --tail 50\`.

`
    : ""
}${
  hasLocal
    ? `### Containers expected per the table above are missing from \`docker ps\`

\`werkmeister feature up\` may have partially failed. Re-run from the workspace root:
\`\`\`bash
werkmeister feature up                # idempotent — starts missing containers
docker compose logs -f    # watch startup if something crashes
\`\`\`
`
    : ""
}`
      : "";

  return `<!--
  AUTO-GENERATED FILE — DO NOT EDIT BY HAND.
  Source:    ~/.werkmeister/services.yaml + ports.yaml
             + .werkmeister/workspace.yml (feature, services, slot)
  Generator: packages/werkmeister-core/src/harness/claude/claude_md.ts :: buildSandboxContextMd
  Regen:     werkmeister workspace init  (or \`werkmeister feature up\`, which rewrites it when out of date)
  To change ports/health endpoints/services, edit services.yaml / ports.yaml.
  To change which services run locally, edit .werkmeister/workspace.yml and rerun.
-->

# Werkmeister Context: ${feature}

${validateBlock}${slotBlock}${lifecycleBlock}${servicesBlock}${containerCommandsBlock}${healthBlock}${proxyBlock}${troubleshootingBlock}`;
}
