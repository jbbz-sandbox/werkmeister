/**
 * Machine-config locations and the registry semantics derived from them —
 * the layer BOTH the `werkmeister` CLI (in-process) and werkmeister-core (which also
 * drives the CLI as a subprocess) read.
 *
 * It exists because the two were resolving the same files independently and
 * disagreeing:
 *
 *  - werkmeister-core looked up registry files by `WERKMEISTER_*_YAML` env var only, so
 *    an `overrides.services_yaml` in config.yaml was invisible to it whenever
 *    env.sh had not been sourced — which is exactly the Claude Desktop / MCP
 *    case, since those servers get a minimal env rather than a login shell;
 *  - the workspaces root was config-first in the CLI and env-first here;
 *  - the k8s-forward table and the feature-slot port math were parsed out of
 *    the same YAML by two hand-written parsers.
 *
 * Everything here is SYNCHRONOUS: the CLI's own config layer is sync top to
 * bottom, and making it await would ripple through every command. Async
 * callers lose nothing by calling a sync reader.
 *
 * Deliberately policy-free — it locates and parses, and never decides what a
 * missing file means. The CLI fails loud on a missing required registry; the
 * dashboard degrades to a null. That split stays with each caller.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { parse as parseYaml } from "yaml";

import { DOT_DIR, dotDir } from "./dot_dir.js";
import { CliNotFoundError } from "./errors.js";
import { error, warn } from "./reporter.js";

/** Expand a leading `~` against the current user's home directory. */
export function expandUser(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** `WERKMEISTER_<name>`; set-but-empty is returned as is, each caller handles "". */
export function envVar(name: string): string | undefined {
  return process.env[`WERKMEISTER_${name}`];
}

/**
 * `WERKMEISTER_FIXTURE=1`: the one switch that keeps a test or fixture run off the
 * host's shared plumbing — Caddy, k8s forwards, telepresence, /etc/hosts and real
 * `gh` (SW-164, SW-177, SW-184). Docker itself is isolated by DOCKER_HOST.
 */
export const isFixture = (): boolean => envVar("FIXTURE") === "1";

/**
 * Why this process must leave the login session alone (launchd's `gui/<uid>`, the user
 * crontab, the shared infra containers), or undefined when it may touch them. Those are
 * keyed on uid and DOCKER_CONFIG, not HOME, so a temp HOME isolates nothing (SW-1054).
 * Equal to HOME, not merely set: a test that moves HOME under the wrapper drives its own fakes.
 */
export function hostSessionSkipReason(): string | undefined {
  if (isFixture()) return "WERKMEISTER_FIXTURE";
  const temp = envVar("TEMP_HOME");
  if (temp && temp === process.env.HOME) return "a with-temp-home HOME";
  return undefined;
}

/**
 * Why this process must leave the one shared w9r-caddy alone, or undefined when it
 * may reload or start it. Only the default home owns it: a `WERKMEISTER_CONFIG_FILE`
 * home pushing its Caddyfile there takes routing down for every workspace (SW-279).
 */
export function sharedProxySkipReason(): string | undefined {
  const host = hostSessionSkipReason();
  if (host) return host;
  if (path.resolve(configPath()) !== path.join(dotDir(os.homedir()), "config.yaml")) {
    return "WERKMEISTER_CONFIG_FILE is not the default home";
  }
  return undefined;
}

export { DOT_DIR, dotDir };

/**
 * Path to the global config YAML.
 *
 * `$*_CONFIG_FILE` names *which* file to read — a location, not a value —
 * so "the YAML is the single source of truth" stays literally true and tests
 * can point the whole set at a temp dir.
 */
export function configPath(): string {
  const override = envVar("CONFIG_FILE");
  return override ? expandUser(override) : path.join(dotDir(os.homedir()), "config.yaml");
}

/** The `~/.werkmeister` directory, derived from {@link configPath} so both relocate together. */
export function sandboxHome(): string {
  return path.dirname(configPath());
}

function isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `~/.werkmeister/config.yaml`. Only the sections the code reads are typed; like
 * {@link ServiceEntry}, this is a claim about the YAML, not a check.
 */
export interface GlobalConfig {
  paths?: Record<string, string>;
  overrides?: Record<string, unknown>;
  jira?: Record<string, unknown>;
  ingress?: Record<string, unknown>;
  models?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Read and parse the global config YAML.
 *
 * A missing file is normal (unconfigured machine) and yields `{}`; a file that
 * exists but does not parse throws, so callers can tell "nothing configured"
 * from "your config is broken" and report each in their own voice.
 */
export function loadConfig(): GlobalConfig {
  const p = configPath();
  if (!fs.existsSync(p)) return {};
  const data = parseConfigFile(p);
  return isDict(data) ? data : {};
}

/** Parse config.yaml. Never the parser's own message or warnings: they quote the file, which may hold a secret. */
export function parseConfigFile(file: string): unknown {
  const text = fs.readFileSync(file, "utf8");
  try {
    return parseYaml(text, { logLevel: "error" });
  } catch (e) {
    const at = (e as { linePos?: { line: number; col: number }[] }).linePos?.[0];
    const where = at ? ` (line ${at.line}, column ${at.col})` : "";
    throw new Error(`${file} is not valid YAML${where}`);
  }
}

/** Load the config YAML; missing/invalid file → `{}` (callers apply defaults). */
export function load(): GlobalConfig {
  try {
    return loadConfig();
  } catch (exc) {
    warn(`Could not parse ${configPath()}: ${exc}`);
    return {};
  }
}

/**
 * Root of the code-standards source tree (`overrides.standards_dir` →
 * `~/.werkmeister/standards`), which is also the organization repo: its
 * `.werkmeister/projects.yaml` holds the shared projects (SW-1597).
 *
 * The standards are one organization's *content*; the CLI is a reusable tool.
 * This is the seam between them — point it at any directory laid out the way
 * `loadStandardsModules` expects and `werkmeister standards check` gates it there
 * too. The default sits beside the registry files, outside the package: the
 * tree must stay writable (`notes graduate` commits into it) and survive an
 * upgrade, and `machine setup` seeds it (SW-640).
 */
export function standardsDirPath(cfg: GlobalConfig = load()): string {
  const override = cfg["overrides"]?.["standards_dir"];
  if (override) {
    return path.resolve(expandUser(String(override)));
  }
  return path.join(sandboxHome(), "standards");
}

// By key name, not a list: these files are hand-edited, so a new secret must be caught by default.
export const SECRET_KEY =
  /token|secret|pass(word|wd)|credential|api_?key|private_?key|access_?key|auth/i;

/**
 * Resolve one registry file: `overrides.<overrideKey>` → `$*_<envName>` →
 * `~/.werkmeister/<basename>`.
 *
 * The YAML override wins over the env var because env.sh is *generated from*
 * the YAML — when the two disagree, the export is the stale one. The env var
 * still ranks above the default so a process that only inherited env.sh (no
 * readable config.yaml) keeps working.
 *
 * An override that names a nonexistent file is returned anyway rather than
 * silently falling through to the default: reading a different registry than
 * the one you configured is the worse failure.
 */
function registryPath(overrideKey: string, envName: string, basename: string): string {
  const override = loadConfig()["overrides"]?.[overrideKey];
  if (override) return path.resolve(expandUser(String(override)));
  const fromEnv = envVar(envName);
  if (fromEnv) return path.resolve(expandUser(fromEnv));
  return path.join(sandboxHome(), basename);
}

/** Path to the service registry (`overrides.services_yaml` → `$WERKMEISTER_SERVICES_YAML` → ~/.werkmeister/services.yaml). */
export function servicesYamlPath(): string {
  return registryPath("services_yaml", "SERVICES_YAML", "services.yaml");
}

/**
 * Per-machine overrides merged LAST into the generated registry. Always in the werkmeister home, as
 * the docs say, even when services.yaml is moved by override or `WERKMEISTER_SERVICES_YAML` (SW-1272).
 */
export function servicesLocalYamlPath(): string {
  return path.join(sandboxHome(), "services.local.yaml");
}

/** Path to the port allocation map (`overrides.ports_yaml` → `$WERKMEISTER_PORTS_YAML` → ~/.werkmeister/ports.yaml). */
export function portsYamlPath(): string {
  return registryPath("ports_yaml", "PORTS_YAML", "ports.yaml");
}

/** Path to the model pricing table (`overrides.model_pricing_yaml` → `$WERKMEISTER_MODEL_PRICING_YAML` → ~/.werkmeister/model-pricing.yaml). */
export function modelPricingYamlPath(): string {
  return registryPath("model_pricing_yaml", "MODEL_PRICING_YAML", "model-pricing.yaml");
}

/**
 * The directory holding per-feature workspaces: `paths.workspaces_root` →
 * `$WERKMEISTER_WORKSPACES_ROOT` → `~/workspace`.
 *
 * Same YAML-over-env precedence as `registryPath`, and here the YAML is
 * load-bearing rather than merely fresher: a GUI-launched process (the VS Code
 * extension host, Claude Desktop) never sourced env.sh at all, so the export it
 * would otherwise depend on does not exist.
 *
 * This is only the ROOT — resolving *which* workspace a cwd sits in is the
 * CLI's own concern (it also auto-detects from the git tree).
 */
export function workspacesRoot(): string {
  const configured = loadConfig()["paths"]?.["workspaces_root"];
  if (configured) return path.resolve(expandUser(String(configured)));
  const fromEnv = envVar("WORKSPACES_ROOT");
  if (fromEnv) return path.resolve(expandUser(fromEnv));
  return path.join(os.homedir(), "workspace");
}

// ---------------------------------------------------------------------------
// Registry semantics
// ---------------------------------------------------------------------------
// Pure functions over an ALREADY-LOADED registry document. Loading it is the
// caller's job precisely because the two callers disagree about what an
// unreadable registry means.

/**
 * A service's `baseline_upstream` split into host and port, or null when it has
 * none. Split on the last `:` so a bracketed IPv6 host survives (SW-102).
 */
export function baselineUpstream(
  name: string,
  def: unknown,
): { host: string; port: number } | null {
  if (!isDict(def) || def["baseline_upstream"] === undefined || def["baseline_upstream"] === null) {
    return null;
  }
  const value = def["baseline_upstream"];
  const match = typeof value === "string" ? /^(\S+):([0-9]{1,5})$/.exec(value) : null;
  const port = match ? Number(match[2]) : 0;
  if (!match || port < 1 || port > 65535) {
    throw new Error(
      `services.yaml: '${name}'.baseline_upstream must be host:port, got ${JSON.stringify(value)}`,
    );
  }
  return { host: match[1], port };
}

/**
 * The probe a service with no `health_endpoint` gets: the compose healthcheck, its k8s forward
 * and the gate's baseline row all read it through {@link healthEndpointOf} (SW-939).
 */
export const DEFAULT_HEALTH_ENDPOINT = "/health";

/**
 * The probe a service's `health_endpoint` names, {@link DEFAULT_HEALTH_ENDPOINT} when unset.
 * `""` stays TCP-only.
 */
export function healthEndpointOf(def: { health_endpoint?: string | null }): string {
  return def.health_endpoint ?? DEFAULT_HEALTH_ENDPOINT;
}

export interface ForwardSpec {
  name: string;
  listen: number;
  remote: number;
  ns: string;
  prefix: string;
  health: string;
}

/**
 * The k8s port-forward table: one entry per forwarded service in services.yaml
 * order, then every `infrastructure:` entry declaring `k8s_forward_port`.
 *
 * A service is forwarded iff it declares `k8s_forward_port` and no
 * `baseline_upstream` (which wins, so its refs never point at a forward). The forward *name*
 * is `k8s_forward_name` when set (an alias differing from the key), else the
 * key. `remote` is the in-pod container port (`internal_port`) for both kinds —
 * `kubectl port-forward deployment/x` binds a pod port, not the cluster-facing
 * Service port (`k8s_port`).
 */
export function forwardSpecs(
  services?: ServicesConfig | null,
  infrastructure?: ServicesConfig | null,
): ForwardSpec[] {
  const specs: ForwardSpec[] = [];
  const collect = (entries: ServicesConfig | null | undefined, nameKey: boolean) => {
    if (!isDict(entries)) return;
    for (const [key, def] of Object.entries(entries)) {
      if (
        !isDict(def) ||
        def["k8s_forward_port"] === null ||
        def["k8s_forward_port"] === undefined ||
        baselineUpstream(key, def)
      ) {
        continue;
      }
      specs.push({
        name: (nameKey && def["k8s_forward_name"]) || key,
        listen: Number(def["k8s_forward_port"]),
        remote: def["internal_port"] as number,
        ns: def["k8s_namespace"] || "",
        prefix: def["k8s_pod_prefix"] || "",
        // An infrastructure entry with none stays TCP-only (docs/configuration.md).
        health: nameKey ? healthEndpointOf(def) : def["health_endpoint"] || "",
      });
    }
  };
  collect(services, true);
  collect(infrastructure, false);
  return specs;
}

/**
 * The `[start, end]` host-port range for a feature slot, from an already-loaded
 * ports.yaml document (`feature_slots.base_port` / `.ports_per_slot`).
 *
 * The `* 100` slot stride is the fixed spacing between slot bases and is
 * independent of `ports_per_slot` (how many of those 100 a slot actually uses).
 * Example: slot 1 → [11100, 11119], slot 2 → [11200, 11219].
 */
export function slotPortRange(slot: number, ports?: PortsConfig | null): [number, number] {
  const featureSlots: NonNullable<PortsConfig["feature_slots"]> =
    isDict(ports) && isDict(ports.feature_slots) ? ports.feature_slots : {};
  const base = featureSlots["base_port"] ?? 11100;
  const span = featureSlots["ports_per_slot"] ?? 20;
  const start = base + (slot - 1) * 100;
  return [start, start + span - 1];
}

/** The `paths:` block of the global config. */
function asDict(value: unknown): Record<string, string> {
  return isDict(value) ? (value as Record<string, string>) : {};
}

// ---------------------------------------------------------------------------
// Workspace resolution and the registry loaders
// ---------------------------------------------------------------------------
// Moved out of the CLI so the dashboard and the extension read the same
// registry through the same precedence, rather than shelling out for it.
//
// `sandboxRoot` / `infraRoot` came along later, at the foot of this file: the
// modules that need them moved here too, and a walk-up anchored on `apps/cli`
// answers the same question from either package.

/**
 * Directory holding the canonical source-repo checkouts (and the
 * hand-authored top-level CLAUDE.md context file).
 *
 * Reads `paths.repos_root` from the global config (`~/.werkmeister/config.yaml`
 * — the single source of truth), falling back to `~/workspace`. The
 * `WERKMEISTER_REPOS_ROOT` env var is a derived export for external processes and
 * is not read at runtime.
 */
export function getReposRoot(): string {
  const value = asDict(loadConfig()["paths"])["repos_root"];
  if (value) {
    return path.resolve(expandUser(value));
  }
  return path.resolve(path.join(os.homedir(), "workspace"));
}

/**
 * The nearest ancestor of *start* (itself included) holding `.werkmeister/workspace.yml`.
 * The workspace root is itself a git worktree, and in the code/ layout repos sit one
 * level deeper, so the nearest `.git` is not a reliable marker.
 */
export function findWorkspaceByManifest(start: string): string | null {
  let dir = path.resolve(start);
  while (true) {
    if (fs.existsSync(path.join(dotDir(dir), "workspace.yml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * The workspace holding the cwd: the nearest ancestor with `.werkmeister/workspace.yml`.
 * Exported because worker.ts imports it.
 */
export function detectWorkspaceFromCwd(): string | null {
  const cwd = process.cwd();
  const byManifest = findWorkspaceByManifest(cwd);
  if (byManifest !== null) return byManifest;

  // Fallback for a workspace with no manifest: a child holding .git, else the parent of the nearest .git.
  try {
    for (const entry of fs.readdirSync(cwd, { withFileTypes: true })) {
      if (entry.isDirectory() && fs.existsSync(path.join(cwd, entry.name, ".git"))) {
        return cwd;
      }
    }
  } catch {
    // unreadable cwd — fall through to the upward walk.
  }
  let dir = cwd;
  while (true) {
    if (fs.existsSync(path.join(dir, ".git"))) {
      return path.dirname(dir);
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Resolve the workspace directory for a feature.
 *
 * A workspace is the parent directory containing git worktrees for a feature:
 *
 *     $WERKMEISTER_WORKSPACES_ROOT/feature-a/     <- workspace (multi-repo)
 *         repo-a/                             <- worktree (.git file)
 *         repo-b/                             <- worktree (.git file)
 *
 *     ~/workspace/                            <- workspace (single-repo)
 *         repo-a/                             <- repo (.git dir)
 *
 * Resolution order:
 *
 * 1. `--workspace` flag (explicit path)
 * 2. `paths.workspaces_root` from the global config (`~/.werkmeister/config.yaml`)
 * 3. Auto-detect from cwd (traverse up to nearest `.git`, return parent)
 * 4. Fallback: `~/workspace`
 */
export function resolveWorkspace(feature: string, workspaceOverride?: string | null): string {
  if (workspaceOverride) {
    return path.resolve(workspaceOverride);
  }

  const configured = asDict(loadConfig()["paths"])["workspaces_root"];
  if (configured) {
    const root = path.resolve(expandUser(configured));
    const cwd = path.resolve(process.cwd());
    // Multi-feature layout: CWD sits inside <root>/<feature>/... .
    // Return the first segment of CWD relative to root — the feature dir.
    // Mirrors init-workspace's workspace-root resolution so every command
    // agrees on what "the workspace" is.
    const rel = path.relative(root, cwd);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return path.join(root, rel.split(path.sep)[0]);
    }
    // CWD is the env root itself (or unrelated). If <root>/<feature>/
    // exists, prefer that (multi-feature). Otherwise return the root
    // as-is (single-repo layout: <root>/<repo>/, no per-feature subdir).
    const featureDir = path.join(root, feature);
    if (fs.existsSync(featureDir) && fs.statSync(featureDir).isDirectory()) {
      return featureDir;
    }
    return root;
  }

  const detected = detectWorkspaceFromCwd();
  if (detected) {
    return detected;
  }

  return path.join(os.homedir(), "workspace");
}

// ---------------------------------------------------------------------------
// YAML loaders
// ---------------------------------------------------------------------------

/**
 * Load a YAML file and return its contents as a dict.
 *
 * Optional configs (`required=false`, the default) preserve today's
 * tolerant behavior: a missing file (or one that parses to something other
 * than a mapping) warns and returns `{}` so callers can proceed with an
 * empty config.
 *
 * Required configs (`required=true`) fail loud instead: a missing file,
 * or one that parses to empty/non-dict content, throws an Error with a
 * message naming the path and stating it is required. This is the
 * deliberate silent-to-loud conversion for DEBT-01/D-02 — required configs
 * must never let generation proceed on empty config.
 */
function loadYaml(filePath: string, { required = false } = {}): Record<string, unknown> {
  if (!fs.existsSync(filePath)) {
    if (required) {
      const msg =
        `Required config file not found: ${filePath}\n` +
        "Run `werkmeister machine setup` to seed the machine-global config in ~/.werkmeister.";
      error(msg);
      throw new Error(msg);
    }
    warn(`Config file not found: ${filePath}`);
    return {};
  }
  const data = parseYaml(fs.readFileSync(filePath, "utf8"));
  if (!isDict(data) || Object.keys(data).length === 0) {
    if (required) {
      const msg =
        `Required config file is empty or invalid: ${filePath}\n` +
        "Run `werkmeister machine setup` to seed the machine-global config in ~/.werkmeister.";
      error(msg);
      throw new Error(msg);
    }
    return {};
  }
  return data;
}

/** Service types whose containers idle (`sleep infinity`) unless `werkmeister feature up --dev` (SW-32). */
export const IDLE_SERVICE_TYPES = ["cli", "library", "extension"];

/**
 * Whether any of *localServices* needs the shared k8s-forwards container (SW-42):
 * it is a cluster workload (`k8s_deployment`), its environment names a forward
 * alias (`k8s-<name>`, `k8s-forwards`) or a `{svc}` ref to a non-local service,
 * or it `depends_on` a non-local service. Generated `<SVC>_URL`s don't count:
 * every container gets those whether it uses them or not. *starting* asks it of only
 * those of them.
 */
export function needsCluster(
  localServices: string[],
  services: ServicesConfig,
  starting: string[] = localServices,
): boolean {
  const remote = (name: string): boolean => !localServices.includes(name);
  return starting.some((name) => {
    const def = services[name];
    if (!isDict(def)) {
      return false;
    }
    if (def.k8s_deployment) {
      return true;
    }
    const env = isDict(def.environment) ? Object.values(def.environment) : [];
    for (const value of env) {
      if (typeof value !== "string") {
        continue;
      }
      if (/\bk8s-[a-z0-9-]+/.test(value)) {
        return true;
      }
      // Same `{svc}` syntax and `${VAR}` exclusion as generate.ts resolveServiceRefs.
      for (const [, ref] of value.matchAll(/(?<!\$)\{([a-zA-Z0-9_-]+)\}/g)) {
        if (remote(ref)) {
          return true;
        }
      }
    }
    return (def.depends_on ?? []).some(remote);
  });
}

/**
 * CPU limit a generated container gets when services.yaml sets no `cpus:`. One
 * home so `werkmeister machine stats` shows the value generation rendered (SW-40). Setup
 * containers get more: a cold `yarn install` is the heaviest single burst.
 */
export const DEFAULT_CPUS = "1.0";
export const DEFAULT_SETUP_CPUS = "2.0";

/** The roles ICM stages take service text for, across work types (SW-190). */
export type StageRole = "research" | "spec" | "implement" | "exercise";

/** A service's or archetype's `stages:` map. */
export type StageText = Partial<Record<StageRole, string>>;

/**
 * One entry under services.yaml `services:` or `setup_services:`. Only the keys
 * the code reads are typed; the rest pass through to compose untouched. Nothing
 * validates the YAML against this — it is a claim, not a check.
 */
export interface ServiceEntry {
  repo?: string;
  /** Container image (default node:22); with no `repo` the service is image-only (SW-230). */
  image?: string;
  path?: string;
  type?: string;
  archetype?: string;
  /** Keys in `caches:`; replaces the archetype's and the detected ones (build_caches.ts). */
  caches?: string[];
  /** Legacy form of `archetype:` — see archetypes.ts. */
  standards?: string[];
  /** `none` or `none: <reason>` marks a service with no tests; the gate skips it (SW-119). */
  test?: string;
  /** Rewrites the repo's generated files (linguist-generated); `pr rebase` runs it at each rebased commit (SW-1292), `pr open` once after its own rebase (SW-1279). */
  regenerate?: string;
  /** Another service whose gate row runs this one's tests too; read by `coveredRows` (SW-574). */
  test_covered_by?: string;
  /** Seconds the gate's test row may run before it is killed; default 1800 (SW-1338). */
  test_timeout?: number;
  validate?: string;
  /** ICM stage text by role; wins over the archetype's per role (archetypes.ts `serviceStageText`, SW-190). */
  stages?: StageText;
  internal_port?: number;
  port_offset?: number;
  k8s_forward_port?: number;
  /** `host:port` a `{service}` ref resolves to instead of k8s-forwards (SW-102). */
  baseline_upstream?: string;
  k8s_forward_name?: string;
  k8s_namespace?: string;
  k8s_pod_prefix?: string;
  health_endpoint?: string;
  graphql_path?: string;
  dockerfile?: string;
  node_modules_volume?: string;
  /** Compose CPU limit; a positive number or numeric string. */
  cpus?: number | string;
  setup_service?: string;
  extra_volumes?: string[];
  extra_services?: Record<string, unknown>;
  depends_on?: string[];
  environment?: Record<string, string>;
  /** Read by feature_routing.ts. */
  feature_router?: {
    hostname?: string;
    k8s?: string;
    remote_hostname?: string;
    remote_upstream?: string;
  } | null;
  [key: string]: unknown;
}

/** One entry under services.yaml `archetypes:` (docs/jit-context-system.md §4.1). */
export interface Archetype {
  standards?: string[];
  mcp_servers?: string[];
  test?: string;
  validate?: string;
  /** Default ICM stage text for its services (SW-190). */
  stages?: StageText;
  caches?: string[];
  /** Skills copied into the workspace's skills dir at init: werkmeister's (SW-1428) or the organization's (SW-1596). */
  skills?: string[];
  [key: string]: unknown;
}

// Resolved in build_caches.ts.
/**
 * One build or package cache under `caches:` in `services.yaml`: where it mounts,
 * which repos use it, and how {@link pruneCaches} frees it.
 *
 * @example
 * ```ts
 * import type { CacheEntry } from "werkmeister-core/sdk";
 *
 * const pnpm: CacheEntry = {
 *   path: "/pnpm-store",
 *   env: { npm_config_store_dir: "/pnpm-store" },
 *   detect: ["pnpm-lock.yaml"],
 *   prune: "pnpm store prune",
 * };
 * console.log(pnpm.volume ?? "werkmeister-pnpm");
 * ```
 */
export interface CacheEntry {
  /** The mount point inside a service's container. */
  path: string;
  /** Env vars that point the tool at `path`. */
  env?: Record<string, string>;
  /** Files whose presence in a repo means its services get this cache. */
  detect?: string[];
  /** The shared Docker volume. Default `werkmeister-<key>`. */
  volume?: string;
  /** Bind this host dir instead of a shared volume. */
  host?: string;
  /** Prune deletes files older than this, written `<N>d`. */
  max_age?: string;
  /** The command prune runs in the cache instead, when there is no `max_age`. */
  prune?: string;
  /** The image that command runs in. Default node:22. */
  image?: string;
}

/** One entry under services.yaml `repos:`. */
export interface RepoEntry {
  services?: string[];
  /** Path prefix → the service, or services (SW-1087), whose tests cover it. */
  path_mappings?: Record<string, string | string[]>;
  no_service_paths?: string[];
  /** Replaces the default (`universal:`) standards for this repo; unset keeps them (standards.ts, SW-937). */
  standards?: string[];
  /** Standards this repo opts out of, whatever asks for them. */
  standards_remove?: string[];
  /** Read by pr_lifecycle.ts: `ship: tag` runs `release_check` in the repo's container. */
  ship?: string;
  release_check?: string;
  /** Read by gate_coverage.ts: the gate warns when a package's lines % fell more than `max_drop` points against `workflow`'s merge-queue run (SW-1744). */
  coverage_check?: { workflow: string; max_drop: number };
  /** Read by pr_lifecycle.ts: the gate runs it in the repo's container for every PR (SW-133). */
  lint?: string;
  /** Shown in werkmeister-context.md; the agent runs it on touched files (`{files}`) before tests (SW-646), and the gate before lint (SW-1496). */
  format?: string;
  /** Tracker component → what it covers, with the path prefixes that belong to it (SW-1209). */
  components?: Record<string, string | { description: string; paths: string[] }>;
  /** The shared github-ingest stack a machine signs in to; read by github_ingest.ts `registryBrokers` (SW-1454). */
  github_ingest?: { broker_url: string; client_id: string };
  [key: string]: unknown;
}

export type ServicesConfig = Record<string, ServiceEntry>;

/** ports.yaml. Only `feature_slots` is read by name; the rest feeds templates as-is. */
export interface PortsConfig {
  feature_slots?: {
    base_port?: number;
    ports_per_slot?: number;
    count?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}
export type ArchetypeRegistry = Record<string, Archetype>;
/**
 * The `caches:` section of `services.yaml`: each {@link CacheEntry} by its key
 * (`caches` in {@link PruneDeps}).
 *
 * @example
 * ```ts
 * import { type CacheRegistry, pruneCaches } from "werkmeister-core/sdk";
 *
 * const caches: CacheRegistry = { turbo: { path: "/turbo-cache", max_age: "14d" } };
 * console.log(
 *   await pruneCaches(
 *     { dryRun: true },
 *     {
 *       caches,
 *       snapshots: async () => [],
 *       busy: async () => [],
 *       run: () => ({ status: 0, stdout: "", stderr: "" }),
 *     },
 *   ),
 * );
 * ```
 */
export type CacheRegistry = Record<string, CacheEntry>;
export type ReposConfig = Record<string, RepoEntry>;

/** Read `~/.werkmeister/services.yaml` (whole document). Required — throws when absent. */
function servicesDoc({ required = true } = {}): Record<string, unknown> {
  return loadYaml(servicesYamlPath(), { required });
}

/**
 * Load the service registry from ~/.werkmeister/services.yaml.
 *
 * services.yaml is a REQUIRED config: a missing or empty file throws
 * instead of silently proceeding with `{}` (DEBT-01 D-02/D-04) — a missing
 * service registry means generation cannot produce correct config.
 */
export function loadServices(): ServicesConfig {
  const data = servicesDoc();
  return (data["services"] ?? data) as ServicesConfig;
}

/**
 * Kube context for the dev cluster (services.yaml top-level `k8s_context`).
 *
 * Consumed by `werkmeister infra intercept`. Required when interception is used, so a
 * missing key fails loud rather than defaulting to whatever kubectl context
 * happens to be current — intercepting the wrong cluster is the failure mode
 * this guards against.
 */
export function getK8sContext(): string {
  const data = servicesDoc();
  const context = data["k8s_context"];
  if (!context || typeof context !== "string") {
    throw new Error(
      "services.yaml has no top-level `k8s_context` key — add the dev " +
        "cluster kube context there (e.g. `k8s_context: orbstack`); " +
        "`kubectl config get-contexts` lists the available names.",
    );
  }
  return context;
}

/**
 * Load setup service definitions from config/services.yaml.
 *
 * Optional: returns `{}` when the file or the `setup_services` section
 * is absent.
 */
export function loadSetupServices(): ServicesConfig {
  const data = servicesDoc({ required: false });
  return (data["setup_services"] ?? {}) as ServicesConfig;
}

/**
 * Load the `infrastructure:` block from config/services.yaml.
 *
 * Holds non-service infra (redis, postgres, mongodb). Any entry that carries
 * k8s-forward coordinates (`k8s_forward_port`) is picked up by the forward-table
 * generator, which reads this alongside loadServices(). Optional: returns `{}`
 * when absent.
 */
export function loadInfrastructure(): ServicesConfig {
  const data = servicesDoc({ required: false });
  return (data["infrastructure"] ?? {}) as ServicesConfig;
}

/**
 * Load port allocation config from ~/.werkmeister/ports.yaml.
 *
 * ports.yaml is a REQUIRED config: a missing or empty file throws instead
 * of silently proceeding with `{}` (DEBT-01 D-02/D-04) — slot allocation
 * and port math cannot proceed on empty config.
 */
export function loadPorts(): PortsConfig {
  return loadYaml(portsYamlPath(), { required: true });
}

/**
 * Load the repo→services mapping from ~/.werkmeister/services.yaml.
 *
 * Returns the `repos:` section, which maps each repo name to its list of
 * services and optional path_mappings.  Returns an empty dict if unavailable.
 */
export function loadReposConfig(): ReposConfig {
  const data = servicesDoc({ required: false });
  return (data["repos"] ?? {}) as ReposConfig;
}

/**
 * Load the `archetypes:` registry from config/services.yaml.
 *
 * Maps archetype name → bundle dict (standards, mcp_servers, ...) — see
 * docs/jit-context-system.md §4.1.  Returns an empty dict if
 * unavailable (a checkout that predates the registry): services then
 * resolve only through the legacy per-service `standards:` form.
 */
export function loadArchetypes(): ArchetypeRegistry {
  const data = servicesDoc({ required: false });
  return (data["archetypes"] ?? {}) as ArchetypeRegistry;
}

/**
 * Load the `mcp_servers:` definition registry from config/services.yaml.
 *
 * Maps server name → verbatim .mcp.json server body — see
 * docs/jit-context-system.md §5.5.  Returns an empty dict if
 * unavailable (a checkout that predates the registry): no MCP projection
 * happens.
 */
export function loadMcpServers(): Record<string, Record<string, unknown>> {
  const data = servicesDoc({ required: false });
  return (data["mcp_servers"] ?? {}) as Record<string, Record<string, unknown>>;
}

/** Load the `caches:` registry; empty for a registry that predates SW-69. */
export function loadCaches(): CacheRegistry {
  const data = servicesDoc({ required: false });
  return (data["caches"] ?? {}) as CacheRegistry;
}

/** Return a sorted list of all known service names. */
export function getServiceNames(): string[] {
  return Object.keys(loadServices()).sort();
}

/**
 * Marks an `extra_volumes` name as one volume shared by every feature
 * (`^pnpm-store:/pnpm-store`): generation mounts it unprefixed and `external`,
 * so no feature's `down --volumes` or `clean` removes it.
 */
export const SHARED_VOLUME_MARKER = "^";

/**
 * The registry's per-feature named volumes; shared (`^`) ones are skipped.
 *
 * Mirrors the volume collection in generateFeatureCompose() and
 * docker-compose.feature.yml.njk: every `node_modules_volume`, plus every
 * `extra_volumes` entry whose left side is a named volume rather than a host
 * bind mount (a "/" marks a bind mount) — across both `services:` and
 * `setup_services:`, and their `extra_services` sidecars.
 */
function registryVolumeBases(): Set<string> {
  const bases = new Set<string>();
  const collect = (defs: Record<string, unknown>): void => {
    for (const def of Object.values(defs)) {
      if (!isDict(def)) {
        continue;
      }
      const nodeModulesVol = def["node_modules_volume"];
      if (typeof nodeModulesVol === "string" && nodeModulesVol) {
        bases.add(nodeModulesVol);
        // SW-110: a clash between repos names it `<repo>-<vol>` (repoScopedNodeModules).
        if (typeof def["repo"] === "string" && def["repo"])
          bases.add(`${def["repo"]}-${nodeModulesVol}`);
      }
      // SW-1234: a sidecar's data volume (SW-933) is `<feature>-<name>` too.
      if (isDict(def["extra_services"])) collect(def["extra_services"]);
      const extraVolumes = def["extra_volumes"];
      if (!Array.isArray(extraVolumes)) {
        continue;
      }
      for (const spec of extraVolumes) {
        if (typeof spec !== "string") {
          continue;
        }
        const volName = spec.split(":")[0];
        if (volName && !volName.startsWith(SHARED_VOLUME_MARKER) && !volName.includes("/")) {
          bases.add(volName);
        }
      }
    }
  };
  collect(loadServices());
  collect(loadSetupServices());
  return bases;
}

/**
 * Return the sorted set of named-volume base names the registry declares.
 *
 * Compose generation isolates these per feature by prefixing the feature
 * name (`<feature>-<base>`), so this is exactly the set of suffixes that
 * identify a per-feature workspace volume. Shared (`^`) volumes are not among
 * them: teardown must never treat one as a feature's.
 */
export function getVolumeBaseNames(): string[] {
  return [...registryVolumeBases()].sort();
}

// ---------------------------------------------------------------------------
// Where the CLI checkout is
// ---------------------------------------------------------------------------

/** The `apps/cli` of the checkout this module sits in, found by walking up; null outside one. */
function ownCheckoutCli(): string | null {
  let dir = import.meta.dirname;
  for (let i = 0; i < 8; i++) {
    const cli = path.join(dir, "apps", "cli");
    if (fs.existsSync(cli)) return cli;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** config.yaml's `paths.werkmeister_root`, the value env.sh exports; null when unset or unreadable. */
function storedWerkmeisterRoot(): string | null {
  try {
    const stored = (loadConfig().paths as Record<string, unknown> | undefined)?.werkmeister_root;
    return typeof stored === "string" && stored ? path.resolve(expandUser(stored)) : null;
  } catch {
    return null;
  }
}

/**
 * The CLI package directory (`<checkout>/apps/cli`) — the root of everything
 * that ships as CODE: `infra/`, `dist/`, the `werkmeister` wrapper.
 *
 * Resolution mirrors {@link sandbox.resolveSandboxBin} because it answers the // name-check: ignore
 * same question: `WERKMEISTER_ROOT` first (the wrapper re-derives and exports it from
 * the *running* checkout, so it is authoritative and beats a nearer one on
 * disk), then a walk up from this module looking for the checkout that owns
 * `apps/cli`.
 *
 * The walk-up is what a bundled consumer cannot do — a `.vsix` has no monorepo
 * around it — which is why `WERKMEISTER_ROOT` ranks first rather than as a fallback.
 * Machine-wide paths (the daemon's plist entry, Caddy, shared infra) hang off this,
 * so it stays on that order; templates and skills read {@link sourceInfraRoot}.
 */
export function sandboxRoot(): string {
  // SW-239: an unpinned test silently builds or writes in main's checkout (or turbo's walk-up).
  if (process.env.NODE_TEST_CONTEXT && !process.env.WERKMEISTER_ROOT_PINNED) {
    throw new Error("sandboxRoot() reached in a test without pinWerkmeisterRoot() (fixtures.mjs)");
  }
  const override = envVar("ROOT");
  if (override) return path.resolve(expandUser(override));
  const own = ownCheckoutCli();
  if (own) return own;
  const installed = installedCliPackage();
  if (installed) return installed;
  throw new CliNotFoundError(
    "Could not locate the werkmeister CLI package. Install it (npm install -g werkmeister) " +
      "or set WERKMEISTER_ROOT to its package directory (a checkout's apps/cli).",
  );
}

/**
 * SW-695: the package directory of the `werkmeister` on *pathEnv*, for an
 * npm-installed core with no checkout around it. The bin's realpath lands in the
 * package (an npm global, or a checkout's apps/cli linked onto PATH); the nearest
 * package.json must name it `werkmeister`, so another tool's `werkmeister` is skipped.
 * shortcut: symlinked bins on PATH only, so pnpm's shell-script shims and a GUI process with a
 * stripped PATH miss it; WERKMEISTER_ROOT covers both.
 */
export function installedCliPackage(pathEnv = process.env.PATH ?? ""): string | null {
  for (const binDir of pathEnv.split(path.delimiter)) {
    if (!binDir) continue;
    let dir: string;
    try {
      dir = path.dirname(fs.realpathSync(path.join(binDir, "werkmeister")));
    } catch {
      continue;
    }
    for (; dir !== path.dirname(dir); dir = path.dirname(dir)) {
      const pkg = path.join(dir, "package.json");
      if (!fs.existsSync(pkg)) continue;
      try {
        if (JSON.parse(fs.readFileSync(pkg, "utf8")).name === "werkmeister") return dir;
      } catch {
        // an unreadable package.json is no CLI package
      }
      break;
    }
  }
  return null;
}

/**
 * The `infra/` dir holding compose files, templates, the proxy UI, schemas and
 * skills. All versioned code — the machine-specific registry files live in
 * `~/.werkmeister` instead, reached via {@link servicesYamlPath} and friends, and
 * everything the CLI *generates* for the shared infra lives under
 * {@link stateInfraRoot}. Nothing writes here at runtime.
 */
export function infraRoot(): string {
  return path.join(sandboxRoot(), "infra");
}

/**
 * The `infra/` the templates and skills are read from: {@link infraRoot}, except that a
 * `WERKMEISTER_ROOT` equal to config.yaml's `paths.werkmeister_root` (env.sh's export into
 * every shell) yields to the checkout this code runs from, so a worktree's build renders its
 * own templates. Reads only: nothing machine-wide is placed from it.
 */
export function sourceInfraRoot(): string {
  const root = sandboxRoot();
  const own = ownCheckoutCli();
  const useOwn = own !== null && own !== root && root === storedWerkmeisterRoot();
  return path.join(useOwn ? own : root, "infra");
}

/**
 * `~/.werkmeister/infra`: the generated runtime files for the shared infra — the
 * Caddyfile, features.json, the pinned kubeconfig, the forwards table and the
 * k8s-forwards compose override. Read-only sibling: {@link infraRoot}.
 *
 * Derived from {@link sandboxHome} so `WERKMEISTER_CONFIG_FILE` relocates it with
 * the rest of `~/.werkmeister`. Always absolute: Compose resolves a relative
 * `${WERKMEISTER_STATE_DIR}` against the compose file's directory, which is the
 * package — exactly where these files must not go.
 */
export function stateInfraRoot(): string {
  return path.resolve(sandboxHome(), "infra");
}

/**
 * The docker container name of a feature's service. Compose generation (template
 * and built-in fallback) and the PR gate's lookup must agree on it, or the gate
 * cannot find the containers compose created (SW-36).
 */
export function containerOf(feature: string, svc: string): string {
  return `${feature}-${svc}`;
}

/**
 * The monorepo root containing the CLI, not the CLI package itself.
 *
 * {@link sandboxRoot} returns `<repo>/apps/cli` — right for `infra/`, wrong for
 * resolving the sibling apps under `<repo>/apps/`. Walks up looking for `apps/`
 * rather than assuming a fixed depth, so a checkout laid out differently (or a
 * `WERKMEISTER_ROOT` already pointing at the repo root) still resolves.
 */
export function monorepoRoot(): string {
  let dir = sandboxRoot();
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(dir, "apps"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return sandboxRoot();
}
