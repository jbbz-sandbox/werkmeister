/**
 * The one fixture built-CLI exercises and core tests run against (SW-292, absorbs SW-234), so no
 * session rebuilds it by hand from `validate:` prose: a temp registry, a workspace whose code repo
 * has a local bare origin, logging fakes for gh and docker, and dead Docker and daemon addresses.
 * `.werkmeister/bin/with-fixture-workspace` (generated at init) runs the built CLI inside one.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import YAML from "yaml";

import { waitingPath } from "./agent_state.js";
import { COMPOSE_FILE } from "./compose_file.js";
import { containerOf } from "./config.js";
import { dotDir } from "./dot_dir.js";
import { writeFakes } from "./fixture_fakes.js";
import { _INGRESS_PROMPTS, isDict, loadIngress } from "./global_config.js";
import { gitEnv } from "./proc.js";
import { projectProblems } from "./projects.js";
import { expandPlaceholders } from "./registry_sync.js";
import { prDir, stageDirs, templateFor } from "./strategies/icm_templates.js";
import { REPOS_DIR, repoDir, repoRel } from "./workspace_layout.js";

export interface FixtureRepo {
  /** Folder in the workspace and under repos_root; its origin is a local bare `o/<name>.git`. */
  name: string;
  /** A file committed on main (pushed as origin/main), then changed in one commit on the branch. */
  change?: string;
  /** With `behind`: main's first moved commit edits `change` too, so a rebase conflicts (SW-857). */
  conflict?: boolean;
}

/** What to seed. Data, so a new dimension is a field, not another boolean; see fixturePreset. */
export interface FixtureOptions {
  /** services.yaml text; copied in, never symlinked (SW-232). Default: one `lib` service at packages/lib. */
  services?: string;
  /** Default: one repo `app` with no change. */
  repos?: FixtureRepo[];
  /** The workspace keeps its repos under `code/`, as a new workspace does. Default: at the root, as older ones do. */
  codeDir?: boolean;
  /** An approved PR file for each repo with a change, and a passing exercise.md. */
  prFile?: boolean;
  /** Containers the fake docker shows the gate as running. */
  running?: string[];
  /** false: no feature and no issue, so close-out skips teardown and the tracker (SW-114). */
  feature?: boolean;
  /** The workspace's `services:`. Default: `lib`. */
  workspaceServices?: string[];
  /** A repo fragment, written to the first repo's `<repos_root>/<name>/.werkmeister/services.yaml` for `registry sync`. */
  fragment?: string;
  /** WERKMEISTER_HOST for the fixture (a fake daemon's URL). Default, and whatever the caller exports: a dead address. */
  daemon?: string;
  /** DOCKER_HOST for the fixture (a fake Engine's `unix://` URL, `startFakeEngine`). Default: a dead socket. */
  engine?: string;
  /** The fake docker runs each `docker exec` command in the first repo, so the gate's lint and test rows pass or fail for real (SW-473). */
  execRuns?: boolean;
  /** Merged over the fixture's workspace.yml, e.g. `{ group: ["SW-2"], work_type: "refactor", context_strategy: "icm" }` (SW-464). */
  workspace?: Record<string, unknown>;
  /** The fake gh reports the PR merged, so `pr status` and `workspace close` run to the end (SW-482). */
  merged?: boolean;
  /** With `gate`: the PR is open and pushed, the fake gh reports it merged, and a release tag on origin contains the merge, so one `pr status` ships it (SW-1174). */
  released?: boolean;
  /** The fake gh's `pr create` exits 1, as when GitHub is down (SW-1197). */
  createFails?: boolean;
  /** The fake gh's `pr view` reports this `mergeable` (default `MERGEABLE`), e.g. `CONFLICTING` for pr watch's conflict wake (SW-922). */
  ghMergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  /** The fake gh's `pr view` `headRefOid`: a 40-hex sha, or `origin` for the PR branch's head in the first repo's bare origin at each view (default `""`, SW-922). */
  ghHead?: string;
  /** The fake gh's `pr view` `files` (repo-relative paths), e.g. `[".werkmeister/services.yaml"]`, so a merged PR touches the registry fragment and `pr status` runs the sync on merge (SW-959). Default none. */
  ghFiles?: string[];
  /** The workspace has a Claude Code session (a transcript under the temp HOME, last written an hour ago so it isn't busy), so `pr open` records it and `pr watch` wakes it, through the failing claude stub (SW-922). */
  session?: boolean;
  /** origin/main gains 2 commits after the branch is cut, so the branch is behind its base (SW-669); with a repo's `conflict`, the first edits its change file (SW-857). */
  behind?: boolean;
  /** The workspace's `issue_id` (`o/<repo>#N`): resolved by the fixture's GitHub project to the fake gh, whose `issue view` answers it (SW-509). */
  issue?: string;
  /** What the fake gh's `issue view` gives for `issue`: its body, its title, and a YAML list of comment texts (SW-884). Default: no body, `fixture issue`, none. */
  issueBody?: string;
  issueTitle?: string;
  issueComments?: string;
  /** Extra front matter for each seeded PR file, e.g. `{ skip_release: "tests only" }` (SW-514); `status` replaces `approved`, verbatim (SW-549). */
  prFields?: Record<string, string>;
  /** Raw front matter lines added to each seeded PR file after `prFields`, unquoted, e.g. `skip_release: no changeset: test-only` (SW-851). */
  prLines?: string[];
  /** Every ports.yaml slot leased to `other-N`, each with its own folder so heldSlots keeps it, for no-slot paths (SW-634). */
  slotsFull?: boolean;
  /** The first repo's `.werkmeister/services.yaml` on the branch, committed over a base fragment on main (`fragment`, else the default registry's), so the gate's fragment row compares the two (SW-664). */
  fragmentChange?: string;
  /** With `fragmentChange`: hold the branch's fragment back until `applyFragmentChange`, so a `workspace init` run first renders compose.yml from the base fragment and `pr gate` sees the branch settings as changed (SW-817). */
  staleCompose?: boolean;
  /** The texts `change` holds on main and on the branch, instead of `base` and `changed`, e.g. two pnpm-lock.yaml copies (SW-696). */
  changeBase?: string;
  changeBranch?: string;
  /** Files of the first repo left with an uncommitted `dirty` line, new or on top of what the branch commits (SW-1391). */
  dirty?: string[];
  /** Top-level keys added to the fixture's config.yaml, e.g. `{ budget: { host_load: 0.01 } }` (SW-670); fixturePreset refuses any key but CONFIG_KEYS. */
  config?: Record<string, unknown>;
  /** An organization folder, copied into the fixture and set as its `overrides.standards_dir` in place of `config`'s path (SW-1629); `keep` picks the files. A copy, since `notes graduate` writes there. */
  standards?: { dir: string; keep?: (file: string) => boolean };
  /** Containers the fake docker shows the scheduler as running, so a start can wait for capacity (SW-685). */
  containers?: FixtureContainer[];
  /**
   * The waiting queue, `scheduler/queue.json` (SW-685), one `<feature>[:<waitedMin>[:<service>,...]]` each.
   * With a wait, the waiter also gets a workspace with a compose.yml, a lease and a waiting.json whose
   * `since` is that many minutes back (and `services`, a service start), so admission prices and ages it (SW-809).
   */
  queue?: string[];
  /** A `postmortem.md` at the workspace root, on the record branch, so close-out runs without `--skip-postmortem` (SW-896). */
  postmortem?: boolean;
  /** `<repos_root>/ws`, a clone of the record origin (`o/ws`, the configured `workspace_repo`) as `machine setup` clones it, so `metrics rebuild` reads the record branch (SW-1126) and `workspace new` has a record repo (SW-1309). Default true; false tests the refusal. */
  workspaceRepo?: boolean;
  /** Each repo a worktree of its source clone, as init makes them, on `<os user>/demo`, so `pr push` and close-out take it (SW-896). */
  worktrees?: boolean;
  /** JIRA_BASE_URL for the fixture (a fake Jira's URL, `startFakeJira`). Default: blank Jira credentials. */
  jira?: string;
  /** CLAUDE_BIN / CODEX_BIN for the fixture, a fake a test sets on purpose (SW-911). In-process only: the wrapper has no flag for them. Default: blank, the failing stub. */
  claudeBin?: string;
  codexBin?: string;
  /** An ICM workflow folder seeded at the temp HOME's `.werkmeister/workflows/<type>/`, or the first repo's (SW-1108). */
  workflow?: FixtureWorkflow;
}

export interface FixtureWorkflow {
  /** The work type: the folder name, since init looks a workflow up only by it. */
  type: string;
  /** Relative path → text: `workflow.yaml` and `stages/<name>.md` only. */
  files: Record<string, string>;
  /** "repo": in the first code repo's base commit, on origin/main like a checked-in workflow. Default: the temp HOME. */
  in?: "repo";
}

/** One running container as `docker inspect` reports it to the scheduler. */
export interface FixtureContainer {
  feature: string;
  /** A folder name, created empty under the fixture's workspaces root: a person's workspace, never preempted. */
  workspace: string;
  startedAt: string;
  /** Bytes reserved. */
  memory: number;
  nanoCpus: number;
  /** `docker exec`s running in it (SW-856): the scheduler treats any as work in flight. */
  execs?: number;
  /** Its folder gets a session parked on a question opened now: waiting on a person (SW-1147), though a person's folder ranks as a person's for its first 5 min (SW-1490). */
  asking?: boolean;
}

// Names become folders under the fixture and lines in the fakes, from a pre-approved wrapper's input.
const NAME = /^[a-z0-9][a-z0-9-]*$/;
const QUEUE_ENTRY =
  /^([a-z0-9][a-z0-9-]*)(?::(\d+)(?::([a-z0-9][a-z0-9-]*(?:,[a-z0-9][a-z0-9-]*)*))?)?$/;

// The only config.yaml keys --config may add: others (jira, github_ingest, paths…) reach real services or repos from a pre-approved run.
const CONFIG_KEYS = ["budget", "workspace_ask_rules", "ingress"];
// The fake gh prints these unescaped in its JSON, so only GitHub's mergeable states, a full sha or `origin` pass (SW-922).
export const GH_MERGEABLE = ["MERGEABLE", "CONFLICTING", "UNKNOWN"];
export const GH_HEAD = /^([0-9a-f]{40}|origin)$/;
// A repo-relative path for the fake gh's PR `files` (SW-959).
export const GH_FILE = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/;
// A fake Jira workflow status for `--jira-statuses` (SW-926): it only reaches the fake's in-memory replies.
export const JIRA_STATUS = /^[A-Za-z][A-Za-z ]{0,30}$/;
// The only workspace.yml keys --workspace may set (SW-900): text and flags the fixture's own files take, and
// `repos`, whose names init keeps under repos_root. Tracker refs reach the fake gh or blank/fake Jira creds.
const WORKSPACE_KEYS = [
  "auto_stop",
  "autonomous",
  "context_strategy",
  "description",
  "group",
  "issue_id",
  "labels",
  "model",
  "repos",
  "standards_override",
  "starting_prompt",
  "task",
  "work_type",
];

export interface FixturePresets {
  /** An approved PR for a one-file change in packages/lib, with `demo-lib` running, for `pr gate`. */
  gate?: boolean;
  /** The file `gate` changes instead of packages/lib/index.js, e.g. `plugins/x/y.ts`; with `fragmentChange` and no `change`, only the fragment changes (SW-664). */
  change?: string;
  /** No feature (`feature: false`). */
  bare?: boolean;
}

export interface Fixture {
  root: string;
  configFile: string;
  /** The workspace folder; commands run from here. */
  workspace: string;
  /** The first code repo's clone, branch `me/demo`, origin a local bare repo. */
  repo: string;
  ghLog: string;
  dockerLog: string;
  /** With `staleCompose`: commit the branch's held-back fragment (SW-817). */
  applyFragmentChange?: () => void;
  /** With `workflow`: where it was seeded, for `--then-append workflow:<path>`. */
  workflowDir?: string;
  /** What a process needs to run against the fixture, HOME (`<root>/home`, empty) included. */
  env: Record<string, string>;
}

export const FIXTURE_FEATURE = "demo";
export const FIXTURE_BRANCH = "me/demo";
/** The workspace folder's own branch, as `workspace new` names it: no other counts as its record (SW-1731). */
export const FIXTURE_RECORD_BRANCH = `${os.userInfo().username}/${FIXTURE_FEATURE}`;
export const FIXTURE_REPO_SLUG = "o/app";
/** The `session` option's Claude Code session id. */
export const FIXTURE_SESSION = "00000000-0000-4000-8000-000000000922";

const SERVICES = `services:
  lib:
    type: cli
    repo: app
    path: packages/lib
    test: "true"
repos:
  app:
    services: [lib]
    path_mappings:
      packages/lib: lib
`;

// SERVICES as repo app's own fragment: the base a `fragmentChange` is diffed against.
const BASE_FRAGMENT = `services:
  lib:
    type: cli
    path: packages/lib
    test: "true"
repo:
  path_mappings:
    packages/lib: lib
`;

const FRAGMENT_FILE = path.join(".werkmeister", "services.yaml");

// Above real workspaces' slots, so a real `up` from a fixture (SW-284) can't clash, and below every
// OS's ephemeral range (Linux 32768+) and k8s NodePorts (30000+), where listen(0) servers and client
// sockets land: one on the gate's port probe read as "held by a host process" (SW-899).
// shortcut: every fixture shares this block, so two parallel gate probes can still meet for under a ms; give each fixture its own block if that flakes.
const PORTS = `feature_slots:
  count: 4
  base_port: 29100
  ports_per_slot: 20
`;

const FIXTURE_PROJECT = "fixture";

// A GitHub project that holds only `o/<repo>#N` refs, so they reach the fake gh while Jira keys
// (SW-2) still resolve to Jira; not `default`, so nothing else moves (SW-509).
const githubProject = (repos: string[]) =>
  `projects:\n  ${FIXTURE_PROJECT}:\n    tracker:\n      id: github\n      org: o\n      repos: [${repos.map((r) => `o/${r}`).join(", ")}]\n`;

// With the fake Jira on, an `SW-N` key needs a project in scope, or projectForIssue refuses it before Jira (SW-1328).
// Its site is the fake's, so the JIRA_* env below applies to it (jiraCredsFor).
const jiraProject = (site: string) =>
  `  sw:\n    tracker:\n      id: jira\n      site: ${site}\n      email: fixture@example.invalid\n      project: SW\n    board:\n      id: 7\n      ready: Ready\n`;

// A Jira project's address with no fake Jira on: `.invalid` never resolves (RFC 2606).
const NO_JIRA = "https://fixture.invalid";

/** `--config`'s projects (SW-1525), each `site: fake` made *site*. Any other site would let a pre-approved run call it. */
function givenProjects(config: FixtureOptions["config"], site: string): unknown {
  const given = config?.["projects"];
  if (typeof given !== "object" || given === null) return given;
  return Object.fromEntries(
    Object.entries(given).map(([name, p]) => {
      if (p?.tracker?.site === undefined) return [name, p];
      if (p.tracker.site !== "fake")
        throw new Error(
          `--config projects.${name}: tracker.site must be \`fake\`, the fixture's own Jira (add --jira to have it answer)`,
        );
      return [name, { ...p, tracker: { ...p.tracker, site } }];
    }),
  );
}

/** What `{{home}}` and the like stand for in a fixture at *root*. */
const fixturePaths = (root: string, config: FixtureOptions["config"]) => {
  const home = path.join(root, "home");
  return {
    home,
    repos_root: path.join(root, "repos"),
    workspaces_root: path.join(root, "ws"),
    werkmeister_home: dotDir(home),
    local_domain: loadIngress(config ?? {}).local_domain,
  };
};

/** `--config`'s `overrides.standards_dir` in a fixture at *root* (SW-1629). Any other override, or a folder outside *root*, is real. */
function givenStandardsDir({ config, standards }: FixtureOptions, root: string) {
  const over = config?.["overrides"];
  if (over === undefined) return standards && path.join(root, "standards");
  const only = "only overrides.standards_dir";
  if (!isDict(over) || !Object.keys(over).length)
    throw new Error(`--config may not set overrides: ${only}, a folder`);
  const refused = Object.keys(over).filter((k) => k !== "standards_dir");
  if (refused.length)
    throw new Error(
      `--config may not set ${refused.map((k) => `overrides.${k}`).join(", ")}: ${only}`,
    );
  const given = over["standards_dir"];
  if (typeof given !== "string") throw new Error("--config overrides.standards_dir: a folder");
  if (standards) return path.join(root, "standards");
  const dir = path.resolve(expandPlaceholders(given, fixturePaths(root, config)));
  if (!dir.startsWith(root + path.sep))
    throw new Error(`--config overrides.standards_dir: ${given} is outside the fixture`);
  return dir;
}

// What the fake gh's `issue view` answers for every ref: open, no status label yet.
const FIXTURE_ISSUE = {
  title: "fixture issue",
  state: "OPEN",
  labels: [],
  assignees: [],
  comments: [],
  url: `https://github.com/${FIXTURE_REPO_SLUG}/issues/1`,
};

/** FIXTURE_ISSUE with the `issueBody`, `issueTitle` and `issueComments` options over it (SW-884). */
function fixtureIssue({ issue, issueBody, issueTitle, issueComments }: FixtureOptions) {
  const given = [issueBody, issueTitle, issueComments].some((v) => v !== undefined);
  if (given && !issue?.includes("#"))
    throw new Error(
      "--issue-body, --issue-title and --issue-comments need --issue with a GitHub ref",
    );
  const comments: unknown = issueComments === undefined ? [] : YAML.parse(issueComments);
  if (!Array.isArray(comments) || comments.some((c) => typeof c !== "string"))
    throw new Error("--issue-comments: a YAML list of texts");
  return {
    ...FIXTURE_ISSUE,
    ...(issueTitle !== undefined && { title: issueTitle }),
    ...(issueBody !== undefined && { body: issueBody }),
    comments: comments.map((body) => ({ author: { login: "fixture" }, body })),
  };
}

const PASS = "| check | result |\n|---|---|\n| fixture | PASS |\n";

const GIT_ENV = {
  GIT_AUTHOR_NAME: "fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

/**
 * The `--gate` / `--bare` shorthands as data; any FixtureOptions field passed beside them wins.
 * Throws when `gate` meets a registry without `lib` in repo `app` at packages/lib: its change would map to no service.
 */
export function fixturePreset({
  gate,
  bare,
  change,
  ...opts
}: FixturePresets & FixtureOptions): FixtureOptions {
  const preset: FixtureOptions = {};
  const allowed = [...CONFIG_KEYS, "projects", "overrides"];
  const refused = Object.keys(opts.config ?? {}).filter((k) => !allowed.includes(k));
  if (refused.length)
    throw new Error(`--config may not set ${refused.join(", ")}: only ${allowed.join(", ")}`);
  if (opts.ghMergeable !== undefined && !GH_MERGEABLE.includes(opts.ghMergeable))
    throw new Error(`ghMergeable: one of ${GH_MERGEABLE.join(", ")}`);
  // Not certs_dir: a real folder, bind-mounted into Caddy (SW-1476).
  const ingress = opts.config?.["ingress"];
  const domains = _INGRESS_PROMPTS.filter((p) => p.key !== "certs_dir");
  if (
    ingress !== undefined &&
    (!isDict(ingress) ||
      Object.entries(ingress).some(
        ([k, v]) =>
          typeof v !== "string" ||
          !domains.some((p) => p.key === k && new RegExp(`^${p.pattern}`).test(v)),
      ))
  )
    throw new Error("--config ingress: only local_domain and remote_domain, each a DNS domain");
  if (opts.ghHead !== undefined && !GH_HEAD.test(opts.ghHead))
    throw new Error("ghHead: a 40-hex commit sha, or origin");
  if (opts.ghFiles?.some((f) => !GH_FILE.test(f)))
    throw new Error("ghFiles: repo-relative paths of letters, digits, _ . - and /");
  // Here too, so a bad one is refused before anything is seeded.
  givenStandardsDir(opts, "/fixture");
  fixtureIssue(opts);
  const unlisted = Object.keys(opts.workspace ?? {}).filter((k) => !WORKSPACE_KEYS.includes(k));
  if (unlisted.length)
    throw new Error(
      `--workspace may not set ${unlisted.join(", ")}: only ${WORKSPACE_KEYS.join(", ")}` +
        (unlisted.includes("harness")
          ? "; for a non-claude harness pass `workspace init --harness <h>` as the werkmeister args"
          : ""),
    );
  for (const c of opts.containers ?? []) {
    const bad = !NAME.test(c.feature)
      ? c.feature
      : !NAME.test(c.workspace)
        ? c.workspace
        : Number.isNaN(Date.parse(c.startedAt))
          ? c.startedAt
          : [c.memory, c.nanoCpus, c.execs ?? 0].find((n) => !Number.isSafeInteger(n) || n < 0);
    if (bad !== undefined)
      throw new Error(
        `--running: bad value ${JSON.stringify(bad)}: feature and workspace are lowercase names, startedAt a date, memory, nanoCpus and execs whole numbers`,
      );
  }
  const badEntry = opts.queue?.find((q) => !QUEUE_ENTRY.test(q));
  if (badEntry !== undefined)
    throw new Error(
      `--queue: bad entry ${JSON.stringify(badEntry)}: <feature>[:<waitedMin>[:<service>,...]], lowercase names and whole minutes`,
    );
  const wf = opts.workflow;
  if (wf) {
    // Same shape as icm_external's NAME_RE: any other name is a folder init never finds.
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(wf.type))
      throw new Error(`--workflow: folder name ${JSON.stringify(wf.type)} is not a work type`);
    const files = Object.keys(wf.files);
    const odd = files.find((f) => f !== "workflow.yaml" && !/^stages\/[a-z0-9-]+\.md$/.test(f));
    if (odd !== undefined || !files.includes("workflow.yaml"))
      throw new Error(
        `--workflow: ${odd ?? "no workflow.yaml"}: only workflow.yaml and stages/<name>.md`,
      );
    const wt = opts.workspace?.["work_type"];
    if (wt !== undefined && wt !== wf.type)
      throw new Error(`--workspace work_type ${wt} would leave the ${wf.type} workflow unused`);
    // Only icm reads the workflow: a jit file would init green without it (SW-1120).
    const cs = opts.workspace?.["context_strategy"];
    if (cs !== undefined && cs !== "icm")
      throw new Error(
        `--workspace context_strategy ${cs} would leave the ${wf.type} workflow unused`,
      );
  }
  // A worktree shares its source's origin/main, so it can't stay behind until a fetch.
  if (opts.worktrees && opts.behind) throw new Error("--worktrees and --behind don't combine");
  // The seeded merge holds the branch as seeded: main can't have moved, nor the branch gain a commit.
  if (opts.released && (opts.behind || opts.staleCompose))
    throw new Error("--released doesn't combine with --behind or --stale-compose");
  // No shared projects: the host's own standards dir must not decide whether a fixture is valid.
  const problems = projectProblems(
    { projects: givenProjects(opts.config, NO_JIRA) },
    { file: "", entries: {} },
  );
  if (problems.length) throw new Error(`--config ${problems.join("; ")}`);
  const libChange = "packages/lib/index.js";
  const gateChange = change ?? (opts.fragmentChange === undefined ? libChange : undefined);
  if (gate && opts.services && gateChange === libChange) {
    const registry = YAML.parse(opts.services);
    const lib = registry?.services?.lib;
    if (lib?.repo !== "app" || lib?.path !== "packages/lib")
      throw new Error(
        "--gate needs a `lib` service in repo `app` (at packages/lib) in the --services registry",
      );
    // The gate maps the change to a service only through path_mappings, so a services-only file ran no test row (SW-1341).
    registry.repos ??= {};
    const app = (registry.repos.app ??= {});
    if (!app.path_mappings?.["packages/lib"]) {
      app.services = [...new Set([...(app.services ?? []), "lib"])];
      app.path_mappings = { ...app.path_mappings, "packages/lib": "lib" };
      opts.services = YAML.stringify(registry);
    }
  }
  if (opts.released) {
    // Without `ship: tag` a merged PR ships with no release at all.
    const registry = YAML.parse(opts.services ?? SERVICES);
    registry.repos ??= {};
    const app = (registry.repos.app ??= {});
    app.ship = "tag";
    app.release_tag ??= "app@*";
    app.release_check ??= "pnpm changeset status --since=origin/main";
    opts.services = YAML.stringify(registry);
    // On opts, which win over the preset: the CLI passes an explicit `merged: false`.
    opts.merged = true;
  }
  if (gate)
    Object.assign(preset, {
      repos: [{ name: "app", change: gateChange, ...(change !== undefined && { conflict: true }) }],
      prFile: true,
      running: [containerOf(FIXTURE_FEATURE, "lib")],
    });
  if (bare) preset.feature = false;
  // `workspace new` runs in `demo` and takes its `services` over any the issue's text names (SW-884).
  else if (!gate && (opts.issueBody ?? opts.issueComments) !== undefined)
    preset.workspaceServices = [];
  return { ...preset, ...opts };
}

/** The workspace a create step made beside *workspace*, else *workspace*: what `--print` reads (SW-884). */
export function printedWorkspace(workspace: string): string {
  const dir = path.dirname(workspace);
  const made = fs
    .readdirSync(dir)
    .map((name) => path.join(dir, name))
    .find((ws) => ws !== workspace && fs.existsSync(path.join(ws, ".werkmeister/workspace.yml")));
  return made ?? workspace;
}

function write(file: string, body: string, mode?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, mode === undefined ? undefined : { mode });
}

/** Seed a fixture under *root* (an empty folder, real path) and return where things are. */
export function seedFixture(root: string, opts: FixtureOptions = {}): Fixture {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe", env: { ...gitEnv(), ...GIT_ENV } });
  const repos = opts.repos ?? [{ name: "app" }];

  // At the temp HOME's default path, so `machine migrate` treats it as the home it is (SW-581).
  const paths = fixturePaths(root, opts.config);
  const { home } = paths;
  // A repo's own fragment uses the placeholders `registry sync` expands; this file skips that sync (SW-1144).
  const services = expandPlaceholders(opts.services ?? SERVICES, paths);
  write(path.join(root, "services.yaml"), services);
  write(path.join(root, "ports.yaml"), PORTS);
  const configFile = path.join(dotDir(home), "config.yaml");
  const projects = {
    ...YAML.parse(
      githubProject(repos.map((r) => r.name)) + (opts.jira ? jiraProject(opts.jira) : ""),
    ).projects,
    ...(givenProjects(opts.config, opts.jira ?? NO_JIRA) as object | undefined),
  };
  const standardsDir = givenStandardsDir(opts, root);
  if (opts.standards)
    fs.cpSync(opts.standards.dir, standardsDir as string, {
      recursive: true,
      dereference: true,
      ...(opts.standards.keep && { filter: opts.standards.keep }),
    });
  const { overrides: _, ...config } = opts.config ?? {};
  write(
    configFile,
    `version: 1
paths:
  repos_root: ${root}/repos
  workspaces_root: ${root}/ws
overrides:
  services_yaml: ${root}/services.yaml
  ports_yaml: ${root}/ports.yaml
  workspace_repo: o/ws
${standardsDir ? `  standards_dir: ${JSON.stringify(standardsDir)}\n` : ""}${YAML.stringify({ ...config, projects })}`,
  );

  const workspace = path.join(root, "ws", FIXTURE_FEATURE);
  const yml: Record<string, unknown> = {
    ...(opts.feature === false
      ? { task: "demo", work_type: "feature" }
      : { feature: FIXTURE_FEATURE, services: (opts.workspaceServices ?? ["lib"]).join(",") }),
    ...(opts.issue
      ? { issue_id: opts.issue, project: opts.issue.includes("#") ? FIXTURE_PROJECT : "sw" }
      : {}),
    ...(opts.workflow && { context_strategy: "icm", work_type: opts.workflow.type }),
    ...opts.workspace,
  };
  const wf = opts.workflow;
  const seedWorkflow = (dir: string) => {
    for (const [rel, body] of Object.entries(wf?.files ?? {})) write(path.join(dir, rel), body);
    return dir;
  };
  // icm_external's lookup: sandboxHome()/workflows/<type>, or <repo>/.werkmeister/workflows/<type>.
  let workflowDir =
    wf && wf.in !== "repo"
      ? seedWorkflow(path.join(dotDir(home), "workflows", wf.type))
      : undefined;
  write(path.join(dotDir(workspace), "workspace.yml"), YAML.stringify(yml));
  if (opts.codeDir) fs.mkdirSync(path.join(workspace, REPOS_DIR), { recursive: true });
  // The gate reads the PR file and exercise.md where the strategy keeps them (SW-464): jit's notes,
  // or icm's propose output, with every earlier stage's output non-empty for the stages row.
  let notes = path.join(dotDir(workspace), "notes");
  if (opts.prFile && yml["context_strategy"] === "icm") {
    const stages = templateFor(String(yml["work_type"] ?? ""), workspace);
    const dirs = stageDirs(stages);
    const own = prDir(stages);
    notes = path.join(workspace, "stages", own, "output");
    for (const d of dirs.slice(0, dirs.indexOf(own)))
      write(path.join(workspace, "stages", d, "output", "seeded.md"), "seeded by the fixture\n");
    // icm's contracts name a review step, so the gate wants a passing review.md too.
    write(path.join(notes, "review.md"), PASS);
  }
  // status goes in verbatim, so a brief can try the forms people write, comments included (SW-549).
  const prUrl = `https://github.com/${FIXTURE_REPO_SLUG}/pull/1`;
  const { status = opts.released ? "open" : "approved", ...prFields } = {
    ...(opts.released && { url: prUrl }),
    ...opts.prFields,
  } as Record<string, string>;
  // prLines go in as written, so a test can seed what YAML.stringify would quote (SW-851).
  const extra =
    (Object.keys(prFields).length ? YAML.stringify(prFields) : "") +
    (opts.prLines ?? []).map((l) => `${l}\n`).join("");
  let applyFragmentChange: (() => void) | undefined;
  let release: { mergeSha: string; head: string; files: string[] } | undefined;
  // pr push takes only the workspace's own <os user>/<workspace> branch (pushOne); the clone keeps me/demo.
  const branch = opts.worktrees ? FIXTURE_RECORD_BRANCH : FIXTURE_BRANCH;
  for (const { name, change, conflict } of repos) {
    // Ends in owner/repo.git so originSlug matches the PR file's repo: (SW-381).
    const remote = path.join(root, "remotes", "o", `${name}.git`);
    fs.mkdirSync(remote, { recursive: true });
    git(remote, "init", "-q", "--bare", "-b", "main");
    // The source clone sits on another branch, so a worktree can check out main (SW-234).
    const source = path.join(root, "repos", name);
    fs.mkdirSync(source, { recursive: true });
    git(source, "init", "-q", "-b", "main");
    git(source, "commit", "-q", "--allow-empty", "-m", "init");
    git(source, "remote", "add", "origin", remote);
    git(source, "push", "-q", "origin", "main");
    if (opts.fragment && name === repos[0]?.name)
      write(path.join(source, FRAGMENT_FILE), opts.fragment);

    const repo = repoDir(workspace, name);
    // Detached: the source still has main checked out until it moves to fixture-source below.
    if (opts.worktrees) git(source, "worktree", "add", "-q", "--detach", repo);
    else git(workspace, "clone", "-q", remote, repoRel(workspace, name));
    const frag = name === repos[0]?.name ? opts.fragmentChange : undefined;
    const changed = [change, frag === undefined ? undefined : FRAGMENT_FILE].filter(Boolean);
    const wfHere = wf?.in === "repo" && name === repos[0]?.name;
    if (wfHere) workflowDir = seedWorkflow(path.join(repo, ".werkmeister", "workflows", wf.type));
    if (changed.length || wfHere) {
      if (change) write(path.join(repo, change), opts.changeBase ?? "base\n");
      if (frag !== undefined) write(path.join(repo, FRAGMENT_FILE), opts.fragment ?? BASE_FRAGMENT);
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "base");
      // HEAD:main, since a detached worktree's `main` is the source's, still at init.
      git(repo, "push", "-q", "origin", "HEAD:main");
    }
    git(repo, "switch", "-q", "-c", branch);
    if (opts.behind) {
      // Pushed from the source clone, so the workspace clone's origin/main stays stale until a fetch.
      git(source, "fetch", "-q", "origin", "main");
      git(source, "switch", "-q", "--detach", "origin/main");
      for (const n of [1, 2]) {
        if (conflict && change && n === 1) {
          write(path.join(source, change), "main moved\n");
          git(source, "add", change);
        }
        git(source, "commit", "-q", "--allow-empty", "-m", `main moved ${n}`);
      }
      git(source, "push", "-q", "origin", "HEAD:main");
    }
    git(source, "switch", "-q", "-c", "fixture-source");
    const held = opts.staleCompose && frag !== undefined;
    if (change) write(path.join(repo, change), opts.changeBranch ?? "changed\n");
    if (frag !== undefined && !held) write(path.join(repo, FRAGMENT_FILE), frag);
    if (change || (frag !== undefined && !held))
      git(
        repo,
        "commit",
        "-q",
        "-am",
        `change ${changed.filter((f) => !held || f !== FRAGMENT_FILE).join(", ")}`,
      );
    if (held)
      applyFragmentChange = () => {
        write(path.join(repo, FRAGMENT_FILE), frag as string);
        // Only it: `dirty` changes stay uncommitted (SW-1391).
        git(repo, "commit", "-q", "-m", `change ${FRAGMENT_FILE}`, "--", FRAGMENT_FILE);
      };
    if (opts.released && name === repos[0]?.name) {
      const pattern = String(YAML.parse(services).repos[name].release_tag);
      // `<pkg>@*` tags that package, which the PR's changeset must name for `release_packages`; `v*` names none.
      const pkg = /^([^*]+)@/.exec(pattern)?.[1] ?? name;
      const tag = pattern.replace(/^\*@/, `${pkg}@`).replace("*", "1.0.0");
      const changeset = ".changeset/fixture.md";
      write(path.join(repo, changeset), `---\n"${pkg}": patch\n---\n\nfixture change\n`);
      git(repo, "add", changeset);
      git(repo, "commit", "-q", "-m", "add changeset");
      const out = (...args: string[]) =>
        git(repo, ...args)
          .toString()
          .trim();
      const head = out("rev-parse", "HEAD");
      const parents = ["-p", "origin/main", "-p", head];
      const mergeSha = out("commit-tree", `${head}^{tree}`, ...parents, "-m", "merge PR 1");
      const merged = [`${mergeSha}:refs/heads/main`, `${mergeSha}:refs/tags/${tag}`];
      git(repo, "push", "-q", "origin", branch, ...merged);
      release = { mergeSha, head, files: [...(changed as string[]), changeset] };
    }
    if (name === repos[0]?.name)
      for (const p of opts.dirty ?? []) {
        fs.mkdirSync(path.dirname(path.join(repo, p)), { recursive: true });
        fs.appendFileSync(path.join(repo, p), "dirty\n");
      }
    if (opts.prFile && changed.length)
      write(
        path.join(notes, `pr-${name}.md`),
        `---\nrepo: o/${name}\nbranch: ${branch}\nbase: main\nstatus: ${status}\n${extra}---\n# feat: fixture change\n\n${PASS}`,
      );
  }
  if (opts.prFile) write(path.join(notes, "exercise.md"), PASS);
  if (opts.postmortem)
    write(path.join(workspace, "postmortem.md"), "# Post-mortem\n\nseeded by the fixture\n");

  // The workspace folder is a git repo with its own local origin, like a real one, so `pr open`
  // commits and pushes the record (its code clones are ignored).
  const record = path.join(root, "remotes", "o", "ws.git");
  fs.mkdirSync(record, { recursive: true });
  git(record, "init", "-q", "--bare", "-b", "main");
  write(
    path.join(workspace, ".gitignore"),
    opts.codeDir ? `/${REPOS_DIR}/\n` : repos.map((r) => `/${r.name}/\n`).join(""),
  );
  // Its first commit is `main`, for the clone's origin/HEAD: a create cuts the new record branch from it.
  git(workspace, "init", "-q", "-b", "main");
  git(workspace, "add", "-A");
  git(workspace, "commit", "-q", "-m", "record");
  git(workspace, "push", "-q", record, "main");
  // `record` is no name `workspace new` looks for, so it finds no clone.
  const clone = path.join(root, "repos", opts.workspaceRepo === false ? "record" : "ws");
  git(root, "clone", "-q", record, clone);
  // `worktree add` takes no folder with files in it: add an empty one, then move its `.git` here.
  const empty = path.join(root, "record-worktree", FIXTURE_FEATURE);
  git(clone, "worktree", "add", "-q", "--no-checkout", "-b", FIXTURE_RECORD_BRANCH, empty);
  fs.rmSync(path.join(workspace, ".git"), { recursive: true });
  fs.renameSync(path.join(empty, ".git"), path.join(workspace, ".git"));
  fs.rmSync(path.dirname(empty), { recursive: true });
  git(clone, "worktree", "repair", workspace);
  git(workspace, "reset", "-q");
  git(workspace, "push", "-q", "-u", "origin", FIXTURE_RECORD_BRANCH);

  const leases: Record<string, { slot: number; workspace: string }> = {};
  if (opts.slotsFull) {
    for (let slot = 1; slot <= YAML.parse(PORTS).feature_slots.count; slot++) {
      const other = path.join(root, "ws", `other-${slot}`);
      fs.mkdirSync(other, { recursive: true });
      leases[`other-${slot}`] = { slot, workspace: other };
    }
  }
  const now = Date.now();
  const queue = (opts.queue ?? []).map((entry, i) => {
    const [feature = entry, waitedMin, services] = QUEUE_ENTRY.exec(entry)?.slice(1) ?? [];
    if (waitedMin === undefined) return feature;
    const ws = path.join(root, "ws", feature);
    const names = services?.split(",");
    // 1 CPU and 1 GiB each, so `budget status` and admission have a cost to show and price.
    const compose = Object.fromEntries(
      (names ?? ["app"]).map((s) => [
        s,
        {
          image: "fixture",
          deploy: { resources: { limits: { cpus: "1" }, reservations: { memory: "1g" } } },
        },
      ]),
    );
    write(path.join(ws, COMPOSE_FILE), YAML.stringify({ services: compose }));
    leases[feature] = { slot: Object.keys(leases).length + 1, workspace: ws };
    write(
      waitingPath(ws),
      JSON.stringify({
        position: i + 1,
        reason: "waiting for capacity",
        ...(names && { services: names }),
        since: new Date(now - Number(waitedMin) * 60_000).toISOString(),
      }),
    );
    return feature;
  });
  // leasesPath() beside configFile: the env that points it here isn't set yet in this process.
  if (Object.keys(leases).length)
    write(path.join(path.dirname(configFile), "scheduler", "leases.json"), JSON.stringify(leases));
  if (opts.queue)
    write(path.join(path.dirname(configFile), "scheduler", "queue.json"), JSON.stringify(queue));
  // Each of `demo`'s own rows is one of its services, so a service start and a stop reach that container (SW-1652).
  const ownServices = [...(opts.workspaceServices ?? ["lib"])];
  const running = new Set(opts.running);
  const containers = (opts.containers ?? []).map((c) => {
    const service = c.feature === FIXTURE_FEATURE ? ownServices.shift() : undefined;
    if (service) running.add(containerOf(FIXTURE_FEATURE, service));
    const ws = path.join(root, "ws", c.workspace);
    fs.mkdirSync(ws, { recursive: true });
    if (c.asking) {
      const at = new Date().toISOString();
      const ask = { kind: "question", what: "Approve the fix?", at };
      write(
        path.join(ws, ".werkmeister", "sessions", "s1.json"),
        JSON.stringify({ status: "busy", at, last: at, ask }),
      );
    }
    const row = [c.feature, ws, c.startedAt, c.memory, c.nanoCpus, c.execs ?? 0];
    return [...row, ...(service ? [service] : [])].join("\t");
  });

  fs.mkdirSync(home, { recursive: true });
  if (opts.session) {
    // Claude Code's folder for a session started in the workspace: every non-alphanumeric becomes "-".
    const dir = path.join(home, ".claude", "projects", workspace.replace(/[^a-zA-Z0-9]/g, "-"));
    const file = path.join(dir, `${FIXTURE_SESSION}.jsonl`);
    write(
      file,
      `${JSON.stringify({ type: "user", cwd: workspace, sessionId: FIXTURE_SESSION })}\n`,
    );
    const hourAgo = new Date(Date.now() - 3_600_000);
    fs.utimesSync(file, hourAgo, hourAgo);
  }
  const fakes = writeFakes(path.join(root, "bin"), {
    prUrl,
    running: [...running],
    containers,
    prState: opts.merged ? "MERGED" : undefined,
    prCreate: opts.createFails ? 1 : undefined,
    mergeable: opts.ghMergeable,
    mergeSha: release?.mergeSha,
    prFiles: opts.ghFiles ?? release?.files,
    ...(opts.ghHead === "origin"
      ? {
          headOrigin: {
            gitDir: path.join(root, "remotes", "o", `${(repos[0] as FixtureRepo).name}.git`),
            branch,
          },
        }
      : { headRefOid: opts.ghHead ?? release?.head }),
    issue: yml["issue_id"] ? fixtureIssue(opts) : undefined,
    // shortcut: every exec runs in the first code repo; map container → repo when a fixture has two.
    execCwd: opts.execRuns ? repoDir(workspace, (repos[0] as FixtureRepo).name) : undefined,
  });

  return {
    root,
    applyFragmentChange,
    workflowDir,
    configFile,
    workspace,
    repo: repoDir(workspace, (repos[0] as FixtureRepo).name),
    ghLog: fakes.ghLog,
    dockerLog: fakes.dockerLog,
    env: {
      ...GIT_ENV,
      // os.homedir() reads HOME, so tokens, locks and anything else under ~ stay in the fixture.
      HOME: home,
      CODEX_HOME: path.join(home, ".codex"),
      GROK_HOME: path.join(home, ".grok"),
      WERKMEISTER_CONFIG_FILE: configFile,
      WERKMEISTER_FIXTURE: "1",
      WERKMEISTER_GH_BIN: fakes.gh,
      WERKMEISTER_DOCKER_BIN: fakes.docker,
      // dockerode honours DOCKER_HOST before any context, so no engine call reaches the host (SW-164).
      // A fixed short path: one under a deep temp root passes macOS's 104-byte socket limit and crashes with EINVAL.
      DOCKER_HOST: opts.engine ?? "unix:///nonexistent/werkmeister-fixture-docker.sock",
      // jiraCredsFor() takes these for the project on the fake's site; the per-site token in
      // secrets.env would lose the fake's port and http, so the env override is the fixture's way in.
      JIRA_BASE_URL: opts.jira ?? "",
      JIRA_EMAIL: opts.jira ? "fixture@example.invalid" : "",
      JIRA_API_TOKEN: opts.jira ? "fixture" : "",
      // A fixture step must not act as the caller on Anthropic, a cluster or GitHub (SW-424).
      ANTHROPIC_API_KEY: "",
      CLAUDE_CODE_OAUTH_TOKEN: "",
      KUBECONFIG: "",
      GH_TOKEN: "",
      GITHUB_TOKEN: "",
      // Blank, claude and codex are the failing stubs, so no `claude -p` reaches a real service;
      // a caller's workspace config would aim init at a real issue (SW-911).
      CLAUDE_BIN: opts.claudeBin ?? "",
      CODEX_BIN: opts.codexBin ?? "",
      OPENCODE_BIN: "",
      WERKMEISTER_WORKSPACE_CONFIG: "",
      // Read before sandboxHome(): a caller's would take the fixture's issue briefings.
      WERKMEISTER_CACHE_FILE: "",
      // Every other binary or path resolver variable, blank so its default applies; fixture-env.test.mjs finds a new one (SW-918).
      WERKMEISTER_BIN: "",
      WERKMEISTER_MODEL_PRICING_YAML: "",
      WERKMEISTER_SERVICES_YAML: "",
      WERKMEISTER_PORTS_YAML: "",
      WERKMEISTER_WORKSPACES_ROOT: "",
      CHROME_BIN: "",
      VSCODE_BIN: "",
      // Claude Code's, in an agent's shell: `feature stop --if-idle` would act on the real workspace.
      CLAUDE_PROJECT_DIR: "",
      // Dead even when the caller's shell exports the real daemon's address (SW-264, SW-426).
      WERKMEISTER_HOST: opts.daemon ?? closedPortUrl(),
      // A refused daemon is retried for a restart gap (15 s default): each fixture step would wait it out (SW-708).
      WERKMEISTER_DAEMON_RETRY_MS: process.env["WERKMEISTER_DAEMON_RETRY_MS"] || "500",
    },
  };
}

// A port just bound and closed, so a call is refused (ECONNREFUSED) like a stopped daemon: fetch
// rejects port 1 as a "bad port" before connecting (SW-708). Sync, since seedFixture is.
// shortcut: another process can take the port between close and use; hold a socket if that flakes.
function closedPortUrl(): string {
  const port = execFileSync(process.execPath, [
    "-e",
    "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})",
  ]).toString();
  return `http://127.0.0.1:${port}`;
}
