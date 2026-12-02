/**
 * Machine-global werkmeister configuration.
 *
 * `~/.werkmeister/config.yaml` is the single source of truth for machine-global
 * settings (repo/workspace roots, optional overrides, and the optional Jira REST
 * credentials). This module owns reading and writing it, and projecting it onto
 * the backward-compat surfaces:
 *
 * - `~/.werkmeister/env.sh`  — `export WERKMEISTER_*=…` lines, sourced by the shell and
 *   by the `werkmeister` wrapper so external processes and the node MCP app still see
 *   the vars.
 * - `~/.zshenv`          — one managed block that sources env.sh (replacing the
 *   old hardcoded exports).
 * - `claude_desktop_config.json` — the werkmeister MCP server's redundant `env`
 *   block is removed (the wrapper self-loads env.sh).
 *
 * The CLI reads *values* only from the YAML (never from `WERKMEISTER_*` env at
 * runtime). The one env var honoured here is `WERKMEISTER_CONFIG_FILE` — it names
 * *which* YAML to read (default `~/.werkmeister/config.yaml`), a location, not a
 * value, so "single source = the YAML" stays literally true and the loader is
 * testable against a temp file.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as YAML from "yaml";

import {
  configPath,
  DOT_DIR,
  envVar,
  expandUser,
  type GlobalConfig,
  load,
  modelPricingYamlPath,
  portsYamlPath,
  sandboxHome,
  servicesLocalYamlPath,
  servicesYamlPath,
  sharedProxySkipReason,
} from "./config.js";
import { SandboxError } from "./errors.js";
import { projectProblems } from "./projects.js";
import { info, warn } from "./reporter.js";

/**
 * One input a command collects. Pure data: it declares what to ask and how to
 * validate, never how to render — the CLI's `wizard.ts` drives these as
 * terminal prompts, the dashboard projects the same specs into a web form.
 * It lives here rather than in the wizard because the specs do, and the wizard
 * is the one module that cannot leave the CLI.
 */
export interface PromptSpec {
  key: string; // config-field name (feature, repos_root, …)
  label: string; // prompt text shown to the user
  help: string; // one-line "why it matters"
  acceptEmpty?: boolean; // may the user submit nothing? (default true)
  multi?: boolean; // comma-separated multi-value (services)
  multiline?: boolean; // free-form prose (form: textarea widget)
  boolean?: boolean; // on/off (form: checkbox; wizard: yes/no)
  refinable?: boolean; // form: offer a "Refine with Claude" button
  refineInstruction?: string | null; // how Claude should rewrite the field
  recommended?: boolean; // strongly-recommended input (feature)
  pattern?: string | null; // anchored regex a non-empty value must match
  placeholder?: string | null; // example value (UI hint; not a default)
  default?: string | null; // a default that doesn't depend on the workspace (shown when no defaultFn runs)
  defaultFn?: ((workspace: string) => string) | null; // derive a default from the workspace
  choicesFn?: (() => string[]) | null; // enumerate valid values (services)
  choiceGroupsFn?: (() => Record<string, string>) | null; // choice → heading it's listed under (service → repo)
  choiceLabelsFn?: (() => Record<string, string>) | null; // choice → label a form shows (the value is unchanged)
}

// ---------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------

const _ABS_PATH = "^/\\S*$"; // absolute path (leading slash, no whitespace)

// `configPath` / `sandboxHome` and the registry-path family are re-exported from
// `werkmeister-core/config` rather than defined here: the dashboard and MCP servers
// resolve the same files out-of-process, and two implementations had already
// drifted apart on precedence. See that module's header.
export {
  configPath,
  modelPricingYamlPath,
  portsYamlPath,
  sandboxHome,
  servicesLocalYamlPath,
  servicesYamlPath,
};

/** Path to the generated shell export file (sibling of the config). */
export function envShPath(): string {
  return path.join(sandboxHome(), "env.sh");
}

// ---------------------------------------------------------------------------
// Registry config locations
// ---------------------------------------------------------------------------
// The service registry, port map and pricing table describe THIS MACHINE's
// services, not the checkout, so they live beside config.yaml in ~/.werkmeister and
// are seeded by `werkmeister machine setup`. Resolution moved to `werkmeister-core/config`
// (re-exported above) — out-of-process consumers now read the same YAML this
// does, instead of relying on the WERKMEISTER_*_YAML exports having been sourced.
// Those exports (see _ENV_MAP) remain as the fallback for a shell.

/**
 * Root of the code-standards source tree (`overrides.standards_dir` →
 * `~/.werkmeister/standards`).
 *
 * The standards are one organization's *content*; the CLI is a reusable tool.
 * This is the seam between them — point it at any directory laid out the way
 * `loadStandardsModules` expects and `werkmeister standards check` gates it there
 * too. The default sits beside the registry files, outside the package: the
 * tree must stay writable (`notes graduate` commits into it) and survive an
 * upgrade, and `machine setup` seeds it (SW-640).
 */
export function standardsDirPath(): string {
  const override = load()["overrides"]?.["standards_dir"];
  if (override) {
    return path.resolve(expandUser(String(override)));
  }
  return path.join(sandboxHome(), "standards");
}

/**
 * Describe why the standards tree is unusable, or "" when it is fine.
 *
 * A missing tree reads as "no modules" to the loader, which carries on: right
 * for a hook that must never block a launch, wrong for anything a human is
 * watching (a workspace inits with an empty routing table and no standards
 * skills, and nothing says so). Every human-facing entry point reports this;
 * the fail-open paths still don't.
 */
export function standardsDirProblem(): string {
  const dir = standardsDirPath();
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
    return "";
  }
  const configured = load()["overrides"]?.["standards_dir"];
  return configured
    ? `standards tree not found: ${dir} (overrides.standards_dir in ${configPath()})`
    : `no standards tree: overrides.standards_dir is unset in ${configPath()} and ` +
        `the default ${dir} does not exist`;
}

/**
 * Path to the hand-edited secrets file (sibling of the config).
 *
 * Lives in `~/.werkmeister` (outside the repo) so real credentials never sit in
 * the checkout. The CLI reads it via `lib/secrets`, and passes containers only
 * the keys each needs (SW-1284), never the whole file as an `env_file`.
 */
export function secretsPath(): string {
  return path.join(sandboxHome(), "secrets.env");
}

export function zshenvPath(): string {
  return path.join(os.homedir(), ".zshenv");
}

/**
 * The interactive rc file, where tab completion is installed.
 *
 * Not `.zshenv`: that one is sourced by every zsh, scripts included, and
 * `compinit`/`bashcompinit` are interactive-shell machinery it has no business
 * paying for.
 */
export function zshrcPath(): string {
  return path.join(os.homedir(), ".zshrc");
}

export function desktopConfigPath(): string {
  return path.join(
    os.homedir(),
    "Library",
    "Application Support",
    "Claude",
    "claude_desktop_config.json",
  );
}

// ---------------------------------------------------------------------------
// YAML → env var projection map
// ---------------------------------------------------------------------------
// (yaml section, key, env var). Emitted to env.sh only when the value is set.
// Consumed by shells and by compose; `werkmeister-core/config` reads the YAML.
const _ENV_MAP: readonly [string, string, string][] = [
  ["paths", "werkmeister_root", "WERKMEISTER_ROOT"],
  ["paths", "repos_root", "WERKMEISTER_REPOS_ROOT"],
  ["paths", "workspaces_root", "WERKMEISTER_WORKSPACES_ROOT"],
  ["overrides", "mcp_port", "WERKMEISTER_MCP_PORT"],
  ["overrides", "node", "WERKMEISTER_NODE"],
  ["overrides", "services_yaml", "WERKMEISTER_SERVICES_YAML"],
  ["overrides", "ports_yaml", "WERKMEISTER_PORTS_YAML"],
  ["overrides", "model_pricing_yaml", "WERKMEISTER_MODEL_PRICING_YAML"],
  ["overrides", "cache_file", "WERKMEISTER_CACHE_FILE"],
  // Consumed by infra/compose/shared-infra.yml, which bind-mounts the cert dir
  // into the Caddy container. Exported so `docker compose` sees it.
  ["ingress", "certs_dir", "WERKMEISTER_CERTS_DIR"],
];

// Managed-block markers for ~/.zshenv (idempotent replace).
const _ZSH_BEGIN = "# >>> werkmeister config >>>";
const _ZSH_END = "# <<< werkmeister config <<<";

// Managed-block markers for ~/.zshrc (tab completion; idempotent replace).
const _COMPLETION_BEGIN = "# >>> werkmeister completion >>>";
const _COMPLETION_END = "# <<< werkmeister completion <<<";

// Old hardcoded exports we migrate away from (stripped from ~/.zshenv on write).
const _LEGACY_EXPORT_VARS = ["SANDBOX_ROOT", "SANDBOX_REPOS_ROOT", "SANDBOX_WORKSPACES_ROOT"]; // name-check: ignore

// ---------------------------------------------------------------------------
// Prompts (repos_root, workspaces_root) — reused by the config command wizard
// ---------------------------------------------------------------------------
export const _CONFIG_PROMPTS: readonly PromptSpec[] = [
  {
    key: "repos_root",
    label: "Repos root (absolute path)",
    help:
      "Directory holding the canonical source-repo clones " +
      "(exported as WERKMEISTER_REPOS_ROOT).",
    acceptEmpty: false,
    pattern: _ABS_PATH,
    placeholder: "/Users/you/workspace",
  },
  {
    key: "workspaces_root",
    label: "Workspaces root (absolute path)",
    help:
      "Directory holding per-feature worktree workspaces " +
      "(exported as WERKMEISTER_WORKSPACES_ROOT).",
    acceptEmpty: false,
    pattern: _ABS_PATH,
    placeholder: "/Users/you/workspace/features",
  },
];

// Migration source (currently-exported env) for each path prompt, so a machine
// configured before the YAML existed migrates by pressing Enter through.
const _PATH_ENV: Record<string, string> = {
  repos_root: "REPOS_ROOT",
  workspaces_root: "WORKSPACES_ROOT",
};

/**
 * Built-in fallback for one `paths:` key — what an unconfigured machine gets.
 *
 * `reposRoot` overrides the home-relative base, so the workspaces root can be
 * derived from a repos root the config or the user has already named.
 */
export function builtinPathDefault(key: string, reposRoot = ""): string {
  const base = reposRoot || path.join(os.homedir(), "workspace");
  return key === "workspaces_root" ? path.join(base, "features") : base;
}

/**
 * The default offered for one `paths:` prompt: stored YAML → exported env →
 * built-in.
 *
 * `resolved` carries the answers already given in *this* run, so on a machine
 * with nothing stored the workspaces root follows the repos root the user just
 * typed. Offering `~/workspace/features` one line after they said their repos
 * live in `~/code` is the wizard talking them into a layout they didn't pick.
 */
export function pathDefault(
  key: string,
  cfg?: GlobalConfig,
  resolved: Record<string, string> = {},
): string {
  const paths = (cfg ?? load())["paths"] ?? {};
  const stored = paths[key] || envVar(_PATH_ENV[key]);
  if (stored) {
    return String(stored);
  }
  const reposRoot =
    resolved["repos_root"] || String(paths["repos_root"] || envVar(_PATH_ENV["repos_root"]) || "");
  return builtinPathDefault(key, reposRoot);
}

// ---------------------------------------------------------------------------
// Load / save
// ---------------------------------------------------------------------------

function isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// By key name, not a list: config is hand-edited, so a new secret must be masked by default.
const SECRET_KEY = /token|secret|pass(word|wd)|credential|api_?key|private_?key|access_?key|auth/i;

const isEmpty = (v: unknown): boolean =>
  v === "" || v == null || (typeof v === "object" && Object.keys(v).length === 0);

/** Deep copy of *value* with every non-empty value under a secret-named key replaced by `<redacted>`. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redact);
  }
  if (!isDict(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      SECRET_KEY.test(k) && !isEmpty(v) ? "<redacted>" : redact(v),
    ]),
  );
}

/** The whole config as YAML with secrets masked: the one view safe to print. */
export function redactedYaml(cfg: GlobalConfig): string {
  return YAML.stringify(redact(cfg));
}

// In config.ts so projects.ts can read the config without importing this module (SW-411).
export { load };

/** Return the `paths:` sub-dict (or `{}`). Used by `lib/config`. */
export function loadPaths(): Record<string, string> {
  const paths = load()["paths"];
  return isDict(paths) ? paths : {};
}

/** The folders a workspace may live directly under: `paths.workspaces_root`, then `~/workspace`. */
export function candidateWorkspaceRoots(): string[] {
  const configured = loadPaths()["workspaces_root"];
  const roots = configured ? [path.resolve(expandUser(configured))] : [];
  return [...new Set([...roots, path.join(os.homedir(), "workspace")])];
}

/** Jira REST credentials: `base_url` and `email` from the YAML, `api_token` from secrets.env. */
export interface JiraSettings {
  base_url?: string;
  email?: string;
  api_token?: string;
  /**
   * Site id for the Atlassian MCP / api.atlassian.com gateway, which addresses
   * sites by id rather than hostname. Not used by the Basic-auth REST path in
   * `werkmeister-core/jira-rest`, so it stays optional.
   */
  cloud_id?: string;
}

/**
 * Return the `jira:` sub-dict (or `{}`) — the optional Jira REST fast path — with
 * `api_token` from secrets.env's `JIRA_API_TOKEN` (SW-945); a token still in an
 * un-migrated config.yaml is the fallback.
 *
 * Deliberately absent from `_ENV_MAP`: env.sh is sourced from ~/.zshenv, so
 * projecting `api_token` there would export a live credential into every shell
 * and every child process.
 */
export function loadJira(): JiraSettings {
  const jira = load()["jira"];
  const settings: JiraSettings = isDict(jira) ? { ...jira } : {};
  const token = secretValue("JIRA_API_TOKEN");
  if (token) settings.api_token = token;
  return settings;
}

// ---------------------------------------------------------------------------
// Ingress (public hostnames Caddy terminates)
// ---------------------------------------------------------------------------

/** Base domains and cert location for the locally-terminated ingress. */
export interface IngressSettings {
  /** Base domain for local docker features (`<service>.<local_domain>`). */
  local_domain: string;
  /** Base domain for remote K8s deployments (`<service>.<remote_domain>`). */
  remote_domain: string;
  /** Directory holding localhost.crt/localhost.key (bind-mounted into Caddy). */
  certs_dir: string;
}

export const INGRESS_DEFAULTS: IngressSettings = {
  // SW-93: sandbox.com belongs to someone else. A machine whose config.yaml sets // name-check: ignore
  // these (every `setup` run writes them) keeps its domains.
  local_domain: "local.werkmeister.io",
  remote_domain: "remote.werkmeister.io",
  certs_dir: path.join(os.homedir(), ".docker", "certs"),
};

/**
 * Return the `ingress:` sub-dict with defaults filled in.
 *
 * These base domains are the single source of truth for every public hostname
 * in the system: `feature_routing` derives per-service hostnames from them, the
 * Caddyfile generator terminates those hostnames, and `bin/generate-certs.sh`
 * puts the same list in the certificate SANs and /etc/hosts. A service may
 * still pin a non-conforming host via `feature_router.hostname`.
 */
export function loadIngress(cfg?: GlobalConfig): IngressSettings {
  const raw = (cfg ?? load())["ingress"];
  const ingress = isDict(raw) ? raw : {};
  const pick = (key: keyof IngressSettings): string => {
    const value = ingress[key];
    return typeof value === "string" && value.trim() ? value.trim() : INGRESS_DEFAULTS[key];
  };
  return {
    local_domain: pick("local_domain"),
    remote_domain: pick("remote_domain"),
    certs_dir: expandUser(pick("certs_dir")),
  };
}

// ---------------------------------------------------------------------------
// GitHub owners (`overrides.workspace_repo`, `overrides.github_org`)
// ---------------------------------------------------------------------------

/**
 * The `owner/repo` whose worktrees become each feature-workspace root.
 *
 * Lives in `overrides:` rather than in a section of its own so `werkmeister machine config`
 * — which rebuilds the YAML and preserves overrides verbatim — cannot drop it.
 * Empty means unconfigured: `werkmeister machine setup` derives the default from the
 * authenticated GitHub user, and warns when it can't.
 */
export function loadWorkspaceRepo(cfg?: GlobalConfig): string {
  const value = (cfg ?? load())["overrides"]?.["workspace_repo"];
  return typeof value === "string" ? value.trim() : "";
}

/** `owner/repo` — GitHub's own slug shape, no scheme and no `.git` suffix. */
const _REPO_SLUG = "[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?/[A-Za-z0-9._-]+$";

/** Workspace-repo prompt — driven by `werkmeister machine setup`. */
export const _WORKSPACE_REPO_PROMPT: PromptSpec = {
  key: "workspace_repo",
  label: "Workspace config repo (owner/repo)",
  help:
    "GitHub repo cloned under the repos root and worktree'd as the root of " +
    "every feature workspace, so .werkmeister/ configs and notes get history. " +
    "Defaults to your own; point it at a shared <org>/sandbox-workspace to " +
    "share workspace configs with your team.",
  acceptEmpty: false,
  pattern: _REPO_SLUG,
  placeholder: "your-org/sandbox-workspace",
};

/**
 * The GitHub owner the service repos live under — nothing here is Werkmeister's own.
 *
 * Standards docs name their canonical examples as `<repo>:<path>`; this is what
 * turns those into links. Defaults to whoever owns the workspace repo, which is
 * the same org for a team that configured one. Empty means unknown, and callers
 * must degrade (name the file, link nothing) rather than guess an owner.
 */
export function loadGithubOrg(cfg?: GlobalConfig): string {
  const c = cfg ?? load();
  const explicit = c["overrides"]?.["github_org"];
  if (typeof explicit === "string" && explicit.trim()) {
    return explicit.trim();
  }
  return loadWorkspaceRepo(c).split("/")[0] ?? "";
}

/**
 * The Jira project key werkmeister's own issues go to
 * (`overrides.werkmeister_issues_project`, e.g. `SW`), upper-cased; "" when unset
 * or not a key. Only read under `issue_tracker: jira`; unset keeps them on
 * GitHub (issues_report.ts's WERKMEISTER_ISSUES_REPO).
 */
export function loadSandboxIssuesProject(cfg?: GlobalConfig): string {
  const value = (cfg ?? load())["overrides"]?.["werkmeister_issues_project"];
  const key = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z][A-Z0-9]+$/.test(key) ? key : "";
}

/** GitHub org/user prompt — driven by `werkmeister machine setup`. */
export const _GITHUB_ORG_PROMPT: PromptSpec = {
  key: "github_org",
  label: "GitHub org for service repos",
  help:
    "Owner of the repos in your services registry. Used to link the " +
    "canonical examples that standards docs cite (github.com/<org>/<repo>).",
  acceptEmpty: false,
  pattern: "[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$",
  placeholder: "your-org",
};

// A DNS domain: dot-separated labels, no scheme, no path, no trailing dot.
const _DOMAIN =
  "[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$";

/** Ingress prompts — driven by `werkmeister machine setup`, alongside `_CONFIG_PROMPTS`. */
export const _INGRESS_PROMPTS: readonly PromptSpec[] = [
  {
    key: "local_domain",
    label: "Local ingress domain",
    help:
      "Base domain for docker features — each routed service is served at " +
      "<service>.<domain> and Caddy terminates TLS for it.",
    acceptEmpty: false,
    pattern: _DOMAIN,
    placeholder: INGRESS_DEFAULTS.local_domain,
  },
  {
    key: "remote_domain",
    label: "Remote (K8s) ingress domain",
    help:
      "Base domain for services routed to the dev cluster instead of a " +
      "local container — served at <service>.<domain>.",
    acceptEmpty: false,
    pattern: _DOMAIN,
    placeholder: INGRESS_DEFAULTS.remote_domain,
  },
  {
    key: "certs_dir",
    label: "Certificate directory (absolute path)",
    help:
      "Where bin/generate-certs.sh writes localhost.crt/.key; bind-mounted " +
      "into the Caddy container (exported as WERKMEISTER_CERTS_DIR).",
    acceptEmpty: false,
    pattern: _ABS_PATH,
    placeholder: INGRESS_DEFAULTS.certs_dir,
  },
];

const _HEADER =
  "# Global werkmeister configuration — single source of truth.\n" +
  "# Managed by `werkmeister machine config`; safe to hand-edit, then run " +
  "`werkmeister machine config --check`.\n";

/**
 * True inside any container: Docker writes `/.dockerenv`. Not the feature env
 * (`WERKMEISTER_FEATURE`): a caller can unset it, and another workspace's
 * container or a devcontainer lacks it (SW-554, SW-572).
 */
export function insideContainer(dockerenv = "/.dockerenv"): boolean {
  return fs.existsSync(dockerenv);
}

/**
 * Refuse to write a host file from inside a container. A workspace container
 * runs with HOME set to the host home and the host's `~/.werkmeister`
 * bind-mounted read-write, and its werkmeister root is the container's /app: a
 * machine config written there pins the host to /app (SW-354), and a compose.yml
 * names /app paths the host's Docker lacks (SW-554). A relocated config
 * (`WERKMEISTER_CONFIG_FILE`) is a scratch run and writes, and so is a file
 * under the container's own temp dir (a temp-HOME test, e.g. `machine migrate`).
 */
export function refuseInsideContainer(file: string, dockerenv = "/.dockerenv"): void {
  // Absolute only: compose callers pass the bare name, which must not resolve against a /tmp cwd.
  const scratch = path.isAbsolute(file) && file.startsWith(os.tmpdir() + path.sep);
  if (insideContainer(dockerenv) && !envVar("CONFIG_FILE") && !scratch) {
    throw new SandboxError(
      `Refusing to write ${file} from inside a container: the host's werkmeister reads it, ` +
        "and the werkmeister root here is the container's /app.\n" +
        "       Run it from the host, or set WERKMEISTER_CONFIG_FILE to a scratch file.",
      "INSIDE_CONTAINER",
    );
  }
}

/** Where the `werkmeister` on PATH really lives (its `apps/cli`), or null when none. */
function installedRoot(): string | null {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    try {
      return path.dirname(fs.realpathSync(path.join(dir, "werkmeister")));
    } catch {}
  }
  return null;
}

/**
 * SW-363: werkmeister_root is self-derived, so a branch-built CLI run on the host
 * (a test without with-temp-home, a worktree's `machine config`) would record its
 * own worktree. Only the installed CLI moves the stored value; to move it by hand,
 * edit config.yaml and run `werkmeister machine config --write`.
 */
function keepStoredRoot(cfg: GlobalConfig): void {
  const next = cfg.paths?.werkmeister_root;
  const stored = load().paths?.werkmeister_root;
  if (!cfg.paths || !next || !stored || next === stored) return;
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  };
  if (real(next) === real(stored) || real(next) === installedRoot()) return;
  warn(
    `Keeping werkmeister_root ${stored}: the running checkout ${next} is not the installed ` +
      `werkmeister. Edit ${configPath()} to move it.`,
  );
  cfg.paths.werkmeister_root = stored;
}

/** config.yaml `github_ingest:` key → its secrets.env name (SW-759). */
export const INGEST_SECRET_KEYS = {
  access_key_id: "GITHUB_INGEST_ACCESS_KEY_ID",
  secret_access_key: "GITHUB_INGEST_SECRET_ACCESS_KEY",
} as const;

/** Per config.yaml block, each credential key → its secrets.env name (SW-759, SW-945). */
const SECRET_KEYS: Record<string, Record<string, string>> = {
  github_ingest: INGEST_SECRET_KEYS,
  jira: { api_token: "JIRA_API_TOKEN" },
};

function secretLines(file: string): string[] {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").replace(/\n+$/, "").split("\n") : [];
}

function writeSecretLines(file: string, lines: string[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

/** *name*'s value in secrets.env, as `loadSecrets` parses it (the last line wins), or undefined. */
function secretValue(name: string): string | undefined {
  const line = secretLines(secretsPath())
    .filter((l) => l.trim().startsWith(`${name}=`))
    .at(-1);
  return line?.slice(line.indexOf("=") + 1).trim() || undefined;
}

/** Set *name* in secrets.env (0600) as its one line, at the end; other lines kept. */
export function writeSecret(name: string, value: string): void {
  const file = secretsPath();
  refuseInsideContainer(file);
  const lines = secretLines(file).filter((l) => !l.trim().startsWith(`${name}=`));
  lines.push(`${name}=${value.trim()}`);
  writeSecretLines(file, lines);
}

/** Drop every *name* line from secrets.env (0600), other lines kept; no file, nothing to do. */
export function removeSecret(name: string): void {
  const file = secretsPath();
  if (!fs.existsSync(file)) return;
  refuseInsideContainer(file);
  const lines = secretLines(file);
  const kept = lines.filter((l) => !l.trim().startsWith(`${name}=`));
  if (kept.length !== lines.length) writeSecretLines(file, kept);
}

/**
 * Credentials belong in secrets.env, not in a file people read to check a setting
 * (SW-759, SW-945). Moves any left in *cfg* there; secrets.env is written before the key
 * leaves config.yaml, so a failed write loses nothing.
 */
function moveSecretKeys(cfg: GlobalConfig): void {
  const file = secretsPath();
  const lines = secretLines(file);
  const sections: string[] = [];
  for (const [section, keys] of Object.entries(SECRET_KEYS)) {
    const block = cfg[section];
    if (!isDict(block)) continue;
    const moved = Object.entries(keys).filter(([key]) => !isEmpty(block[key]));
    if (!moved.length) continue;
    for (const [key, name] of moved) {
      // secrets.env wins, as the reader does: a key rotated there isn't overwritten by the stale one.
      if (!lines.some((l) => l.trim().startsWith(`${name}=`))) {
        lines.push(`${name}=${String(block[key]).trim()}`);
      }
    }
    cfg[section] = Object.fromEntries(Object.entries(block).filter(([key]) => !(key in keys)));
    sections.push(section);
  }
  if (!sections.length) return;
  writeSecretLines(file, lines);
  info(`Moved the ${sections.join(" and ")} credentials from ${configPath()} to ${file}`);
}

/**
 * `loadConfig()` for a caller about to write config.yaml: a file that exists but won't read
 * or parse, or parses to something other than a mapping, throws, where {@link load} would hand
 * back `{}` for the write to replace it (SW-1386).
 */
export function loadForWrite(): GlobalConfig {
  const refuse = (reason: string) =>
    new SandboxError(`Could not read config.yaml, nothing changed: ${reason}`, "CONFIG_UNREADABLE");
  const p = configPath();
  let data: unknown;
  try {
    data = fs.existsSync(p) ? YAML.parse(fs.readFileSync(p, "utf8")) : null;
  } catch (e) {
    throw refuse((e as Error).message);
  }
  // null: a missing or empty file, i.e. nothing configured yet.
  if (data !== null && !isDict(data)) throw refuse("its top level is not a mapping");
  return (data ?? {}) as GlobalConfig;
}

/** Write the config YAML (creating ~/.werkmeister/ as needed); refuses over one that won't parse. */
export function save(cfg: GlobalConfig): string {
  // First: moveSecretKeys below writes secrets.env before config.yaml.
  loadForWrite();
  const p = configPath();
  refuseInsideContainer(p);
  keepStoredRoot(cfg);
  moveSecretKeys(cfg);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, _HEADER + YAML.stringify(cfg));
  // Owner-only, like the secrets file: an un-migrated hand edit can still hold a credential.
  // chmod separately: writeFileSync's mode applies to a file it creates, not to one that
  // already exists at the default 644.
  fs.chmodSync(p, 0o600);
  return p;
}

// ---------------------------------------------------------------------------
// env.sh generation
// ---------------------------------------------------------------------------

/** POSIX shell quoting. */
function shQuote(s: string): string {
  if (s === "") return "''";
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s;
  return "'" + s.replace(/'/g, "'\"'\"'") + "'";
}

/** Render the `export WERKMEISTER_*=…` shell text from the config. */
export function renderEnvSh(cfg: GlobalConfig): string {
  const lines = [
    `# Generated by \`werkmeister machine config\` from ${configPath()} — DO NOT EDIT.`,
    "# Sourced by ~/.zshenv and the `werkmeister` wrapper for backward compatibility.",
  ];
  for (const [section, key, envVar] of _ENV_MAP) {
    const value = (cfg[section] as Record<string, unknown> | undefined)?.[key];
    if (value === null || value === undefined || value === "") {
      continue;
    }
    // Every mapped value is a path or a scalar; expand a leading `~` here so
    // consumers that don't do shell tilde expansion (docker compose reading
    // WERKMEISTER_CERTS_DIR, node reading WERKMEISTER_SERVICES_YAML) get a real path.
    const text = String(value);
    lines.push(`export ${envVar}=${shQuote(text.startsWith("~") ? expandUser(text) : text)}`);
  }
  return lines.join("\n") + "\n";
}

export function writeEnvSh(cfg: GlobalConfig): string {
  const p = envShPath();
  refuseInsideContainer(p);
  keepStoredRoot(cfg);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, renderEnvSh(cfg));
  return p;
}

// ---------------------------------------------------------------------------
// ~/.zshenv managed block
// ---------------------------------------------------------------------------

function managedBlock(): string {
  // The shell reads it at login, before any WERKMEISTER_CONFIG_FILE: the default home's name.
  const home = DOT_DIR;
  return (
    `${_ZSH_BEGIN}\n` +
    "# Managed by `werkmeister machine config` — do not edit; regenerated on `werkmeister machine config`.\n" +
    `[ -f "$HOME/${home}/env.sh" ] && . "$HOME/${home}/env.sh"\n` +
    `${_ZSH_END}\n`
  );
}

/** Remove the block delimited by *begin* and *end*, plus any line matching *drop*. */
export function stripBlock(
  text: string,
  begin: string,
  end: string,
  drop: (line: string) => boolean = () => false,
): string {
  const out: string[] = [];
  let inBlock = false;
  for (const line of text.split("\n")) {
    if (line.trim() === begin) {
      inBlock = true;
      continue;
    }
    if (line.trim() === end) {
      inBlock = false;
      continue;
    }
    if (inBlock || drop(line)) {
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

/** A legacy hardcoded SANDBOX_* export, which env.sh now owns. */ // name-check: ignore
function isLegacyExport(line: string): boolean {
  const stripped = line.trim();
  return (
    stripped.startsWith("export ") &&
    _LEGACY_EXPORT_VARS.some((v) => stripped.slice("export ".length).startsWith(`${v}=`))
  );
}

/** Re-append *block* at the end of *target*, replacing any prior copy. Changed? */
function installBlock(target: string, body: string, block: string, original: string): boolean {
  const updated = (body ? body.replace(/\n+$/, "") + "\n\n" : "") + block;
  if (updated === original) {
    return false;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, updated);
  return true;
}

/**
 * Idempotently install the managed source-block in ~/.zshenv.
 *
 * Removes any prior managed block and legacy hardcoded exports, then appends a
 * fresh block. Returns true if the file content changed.
 */
export function ensureZshenvSources(p?: string): boolean {
  const target = p ?? zshenvPath();
  const original = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
  const body = stripBlock(original, _ZSH_BEGIN, _ZSH_END, isLegacyExport);
  return installBlock(target, body, managedBlock(), original);
}

/**
 * Idempotently install `werkmeister` and `w9r` tab completion in ~/.zshrc.
 *
 * `complete -C` is bash's protocol, reached in zsh through bashcompinit — one
 * `werkmeister __complete` callback then serves both shells, with no generated
 * completion script to go stale. Appended last so an rc that runs `compinit`
 * itself (oh-my-zsh and friends) has already done so. The guards cover the rc
 * that never does — bashcompinit would fail with "compdef: not found" — and the
 * shell where even our own `compinit` cannot run (a non-interactive zsh sourcing
 * the rc), where the block must stay silent rather than spill errors.
 *
 * Returns true if the file content changed. zsh only — bash users have the
 * two-line snippet in the README.
 */
export function ensureZshrcCompletion(p?: string): boolean {
  const target = p ?? zshrcPath();
  const original = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
  const body = stripBlock(original, _COMPLETION_BEGIN, _COMPLETION_END);
  const block =
    `${_COMPLETION_BEGIN}\n` +
    "# Managed by `werkmeister machine setup` — do not edit; regenerated on `werkmeister machine setup`.\n" +
    "if (( $+commands[werkmeister] )); then\n" +
    "  (( $+functions[compdef] )) || { autoload -Uz compinit && compinit }\n" +
    "  if (( $+functions[compdef] )); then\n" +
    "    autoload -Uz +X bashcompinit && bashcompinit\n" +
    "    complete -C 'werkmeister __complete' werkmeister w9r\n" +
    "  fi\n" +
    "fi\n" +
    `${_COMPLETION_END}\n`;
  return installBlock(target, body, block, original);
}

// ---------------------------------------------------------------------------
// claude_desktop_config.json
// ---------------------------------------------------------------------------

/** The tool's MCP server entry: `werkmeister internal mcp`, or `werkmeister mcp` before SW-186. */
function isSandboxServer(body: Record<string, unknown>): boolean {
  const command = String(body["command"] ?? "");
  return path.basename(command) === "werkmeister" && serverArgs(body).length > 0;
}

/** The entry's args, when it launches the MCP server: `mcp` or `internal mcp` first. */
function serverArgs(body: Record<string, unknown>): unknown[] {
  const args = (body["args"] as unknown[] | undefined) ?? [];
  return args[0] === "mcp" || (args[0] === "internal" && args[1] === "mcp") ? args : [];
}

/**
 * Drop the redundant `env` block from the werkmeister MCP server entry, and move
 * a pre-SW-186 `mcp` to `internal mcp`.
 *
 * Idempotent; no-op when the file, the server, or the block is absent, and when a relocated
 * home or a test run would reach the person's own Desktop config (SW-957). Returns true if a
 * change was written, or with *checkOnly* would be.
 */
export function patchDesktopConfig(p?: string, checkOnly = false): boolean {
  if (!p && sharedProxySkipReason()) return false;
  const target = p ?? desktopConfigPath();
  if (!fs.existsSync(target)) {
    return false;
  }
  let data: { mcpServers?: Record<string, unknown> };
  try {
    data = JSON.parse(fs.readFileSync(target, "utf8"));
  } catch (exc) {
    warn(`Could not parse ${target}: ${exc}`);
    return false;
  }

  let changed = false;
  for (const body of Object.values(data["mcpServers"] ?? {})) {
    if (!isDict(body) || !isSandboxServer(body)) continue;
    if ("env" in body) {
      delete body["env"];
      changed = true;
    }
    if (serverArgs(body)[0] === "mcp") {
      body["args"] = ["internal", ...serverArgs(body)];
      changed = true;
    }
  }

  if (changed && !checkOnly) {
    fs.writeFileSync(target, JSON.stringify(data, null, 2) + "\n");
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Drift check
// ---------------------------------------------------------------------------

/** Return a list of drift/setup problems (empty = healthy). */
export function check(cfg: GlobalConfig): string[] {
  const problems: string[] = [];

  if (!fs.existsSync(configPath())) {
    problems.push(
      `config file missing: ${configPath()} — run \`werkmeister machine config --write\``,
    );
    return problems;
  }

  const paths = cfg["paths"] ?? {};
  for (const key of ["repos_root", "workspaces_root"]) {
    const value = paths[key];
    if (!value) {
      problems.push(`paths.${key} is not set`);
    } else {
      const expanded = expandUser(String(value));
      if (!(fs.existsSync(expanded) && fs.statSync(expanded).isDirectory())) {
        problems.push(
          `paths.${key} does not exist: ${value} — create it, or set another with \`werkmeister machine config --${key.replace("_", "-")} <path>\``,
        );
      }
    }
  }

  const standardsProblem = standardsDirProblem();
  if (standardsProblem) {
    problems.push(standardsProblem);
  }
  problems.push(...projectProblems(cfg));

  const envPath = envShPath();
  if (!fs.existsSync(envPath)) {
    problems.push(`${envPath} missing — run \`werkmeister machine config --write\``);
  } else if (fs.readFileSync(envPath, "utf8") !== renderEnvSh(cfg)) {
    problems.push(`${envPath} is stale — run \`werkmeister machine config --write\` to regenerate`);
  }

  // Only save() moves credentials (SW-1285), so a config never rewritten still holds them in plain text.
  const inYaml = Object.entries(SECRET_KEYS).flatMap(([section, keys]) => {
    const block = cfg[section];
    return isDict(block)
      ? Object.keys(keys)
          .filter((key) => !isEmpty(block[key]))
          .map((key) => `${section}.${key}`)
      : [];
  });
  if (inYaml.length) {
    problems.push(
      `credential in config.yaml (${inYaml.join(", ")}) — run \`werkmeister machine config --write\` to move it to secrets.env`,
    );
  }

  // A relocated home never writes ~/.zshenv (SW-866), so it can't drift there.
  const zpath = zshenvPath();
  if (
    !sharedProxySkipReason() &&
    (!fs.existsSync(zpath) || !fs.readFileSync(zpath, "utf8").includes(_ZSH_BEGIN))
  ) {
    problems.push(`${zpath} does not source env.sh — run \`werkmeister machine config --write\``);
  }

  // Nor the Claude Desktop config (SW-957).
  const dpath = desktopConfigPath();
  if (!sharedProxySkipReason() && fs.existsSync(dpath)) {
    try {
      const data = JSON.parse(fs.readFileSync(dpath, "utf8"));
      for (const body of Object.values(data["mcpServers"] ?? {})) {
        if (isDict(body) && isSandboxServer(body) && "env" in body) {
          problems.push(
            `${dpath}: werkmeister server still has a stale \`env\` block — ` +
              "run `werkmeister machine config --write`",
          );
        }
        if (isDict(body) && isSandboxServer(body) && serverArgs(body)[0] === "mcp") {
          problems.push(
            `${dpath}: werkmeister server still launches \`mcp\`, not \`internal mcp\` — ` +
              "run `werkmeister machine config --write`",
          );
        }
      }
    } catch {
      // malformed Desktop config isn't ours to diagnose here
    }
  }

  return problems;
}
