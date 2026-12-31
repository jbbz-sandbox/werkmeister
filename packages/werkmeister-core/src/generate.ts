/**
 * File generation for per-feature Docker Compose, .env, supergraph, and Caddyfile.
 *
 * Uses nunjucks templates from the templates/ directory when available,
 * otherwise falls back to programmatic generation.
 *
 * As of Phase 3, the per-feature `compose.yml` and `.env` are written
 * directly to the workspace root, while `supergraph-config.yml` lives in
 * `<workspace>/.werkmeister/`. The legacy `<werkmeister-root>/generated/` output
 * directory is no longer produced.
 */

import { createPrivateKey, X509Certificate } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";

import nunjucks from "nunjucks";
import * as YAML from "yaml";

import { candidateServiceNames, withComposeMounts } from "./archetypes.js";
import { applyCaches } from "./build_caches.js";
import { projectName } from "./compose.js";
import { COMPOSE_FILE, migrateWorkspaceCompose } from "./compose_file.js";
import {
  type ArchetypeRegistry,
  baselineUpstream,
  type CacheRegistry,
  containerOf,
  DEFAULT_CPUS,
  DEFAULT_SETUP_CPUS,
  dotDir,
  healthEndpointOf,
  IDLE_SERVICE_TYPES,
  loadArchetypes,
  loadCaches,
  loadPorts,
  loadReposConfig,
  loadServices,
  loadSetupServices,
  resolveWorkspace,
  type ServiceEntry,
  type ServicesConfig,
  SHARED_VOLUME_MARKER,
  sandboxRoot,
  sourceInfraRoot,
  stateInfraRoot,
} from "./config.js";
import { SandboxError } from "./errors.js";
import { loadFeatureRouters } from "./feature_routing.js";
import { loadIngress, refuseInsideContainer } from "./global_config.js";
import { buildSandboxContextMd } from "./harness/claude/claude_md.js";
import { sandboxLock } from "./locks.js";
import { workspaceServices } from "./registry_sync.js";
import { info, success, warn } from "./reporter.js";
import { getSecretsPath, loadSecrets, resolveSecrets } from "./secrets.js";
import {
  allocateSlot,
  getAllSlotsFromDocker,
  getPortRange,
  getServicePort,
  type SlotEntry,
} from "./slots.js";
import { repoDirs } from "./standards.js";
import { tempHomeWrapper } from "./temp_home.js";
import { repoDir, repoRel } from "./workspace_layout.js";
import { quoteEnvValue, readAutoStop } from "./workspace_prompts.js";
import { ensureGeneratedIgnored } from "./worktrees.js";

function isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** jinja truthiness: empty dicts/lists are falsy (JS objects are always truthy). */
function jinjaTruthy<T>(value: T): value is NonNullable<T> {
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === "object") return Object.keys(value).length > 0;
  return Boolean(value);
}

function setdefault(obj: Record<string, unknown>, key: string, value: unknown): void {
  if (!(key in obj)) {
    obj[key] = value;
  }
}

/**
 * Return the absolute host path of a git worktree's admin dir, if any.
 *
 * When a repo checkout is a linked git worktree (created via `git worktree
 * add`), its `.git` is a *file* containing `gitdir: <path>` pointing at
 * the main repo's `.git/worktrees/<name>`. That admin dir lives outside the
 * mounted checkout, so git commands inside the container fail to resolve the
 * worktree unless it's bind-mounted at the same absolute path.
 *
 * Returns the gitdir path (string) that needs mounting, or `null` when `.git`
 * is a normal directory (a non-worktree checkout needs no extra mount).
 */
function resolveWorktreeGitdir(repoCheckoutPath: string): string | null {
  const gitPath = path.join(repoCheckoutPath, ".git");
  let stat: fs.Stats;
  try {
    stat = fs.statSync(gitPath);
  } catch {
    return null;
  }
  if (!stat.isFile()) {
    return null;
  }
  for (const line of fs.readFileSync(gitPath, "utf8").split("\n")) {
    if (line.startsWith("gitdir:")) {
      const gitdir = line.slice(line.indexOf(":") + 1).trim();
      // Only mount when the admin dir is outside the checkout tree
      // (always true for worktrees; the pointer is absolute).
      const rel = path.relative(repoCheckoutPath, gitdir);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        return gitdir;
      }
    }
  }
  return null;
}

/** Registry sections a caller already loaded; an absent or empty one is read from disk. */
export interface RegistryConfig {
  services?: ServicesConfig;
  ports?: Record<string, unknown>;
  setup_services?: ServicesConfig;
  archetypes?: ArchetypeRegistry;
  caches?: CacheRegistry;
}

/**
 * Return concrete `[servicesConfig, portsConfig]` dicts.
 *
 * Uses *config*'s `"services"`/`"ports"` entries when present and
 * non-empty, otherwise falls back to loading them directly. This keeps the
 * return type a concrete dict (never null) now that `loadServices`/
 * `loadPorts` themselves return concrete dicts (DEBT-01).
 */
function resolveServicesAndPorts(
  config: RegistryConfig | null | undefined,
): [ServicesConfig, Record<string, unknown>] {
  const servicesFromConfig = config ? config["services"] : null;
  const portsFromConfig = config ? config["ports"] : null;
  const servicesConfig = jinjaTruthy(servicesFromConfig) ? servicesFromConfig : loadServices();
  const portsConfig = jinjaTruthy(portsFromConfig) ? portsFromConfig : loadPorts();
  return [servicesConfig, portsConfig];
}

// ---------------------------------------------------------------------------
// nunjucks environment — jinja2 compatibility layer
// ---------------------------------------------------------------------------
//
// The templates on disk are written in the jinja2 dialect, so the nunjucks
// replicates the jinja2 `Environment` options and papers over the jinja/Python
// idioms the templates rely on:
//
// - jinja2 options were `keep_trailing_newline=True` + `jinja2.ext.do`, with
//   trim_blocks/lstrip_blocks/autoescape left at their (False) defaults.
//   nunjucks always keeps the trailing newline and defaults trimBlocks/
//   lstripBlocks to false, so only `autoescape: false` needs setting
//   (nunjucks defaults it to true) plus a custom `{% do %}` tag.
// - `list.append(...)` inside `{% do %}` operates on arrays the template
//   itself creates with `{% set x = [] %}` — provided via a non-enumerable
//   Array.prototype.append.
// - `dict.get(key, default)` / `dict.items()` on context data — provided by
//   `jinjaContext`, which stamps non-enumerable methods on plain objects.
// - jinja's `map(attribute=...)` filter has no nunjucks equivalent — added.
// - jinja treats empty dicts/lists as falsy in `{% if %}`; JS does not. The
//   loader rewrites every if/elif condition to `__truthy(<expr>)` (a template
//   global) at load time — templates on disk stay byte-identical.

// The slice of nunjucks' undocumented parser API that `{% do %}` uses.
interface TagParser {
  nextToken(): { value: string };
  parseSignature(throwErrors: null, noParens: boolean): unknown;
  advanceAfterBlockEnd(name: string): void;
}
interface TagNodes {
  CallExtension: new (ext: object, method: string, args: unknown) => unknown;
}

class DoExtension {
  tags = ["do"];

  parse(parser: TagParser, nodes: TagNodes): unknown {
    const tok = parser.nextToken();
    const args = parser.parseSignature(null, true);
    parser.advanceAfterBlockEnd(tok.value);
    return new nodes.CallExtension(this, "run", args);
  }

  // Evaluating the args is the whole point (e.g. `arr.append(x)`); emit nothing.
  run(..._args: unknown[]): string {
    return "";
  }
}

const _IF_CONDITION_RE = /(\{%-?\s*(?:el)?if\s+)([\s\S]+?)(\s*-?%\})/g;

/** FileSystemLoader that rewrites if-conditions for jinja truthiness. */
class JinjaCompatLoader extends nunjucks.FileSystemLoader {
  getSource(name: string): nunjucks.LoaderSource {
    const source = super.getSource(name);
    if (source && typeof source.src === "string") {
      source.src = source.src.replace(
        _IF_CONDITION_RE,
        (_m: string, open: string, cond: string, close: string) =>
          `${open}__truthy(${cond})${close}`,
      );
    }
    return source;
  }
}

const _DICT_GET = function (this: Record<string, unknown>, key: string, dflt?: unknown): unknown {
  return key in this ? this[key] : dflt;
};
const _DICT_ITEMS = function (this: Record<string, unknown>): Array<[string, unknown]> {
  return Object.entries(this);
};

/** Recursively stamp the dict methods jinja templates call (`get`, `items`). */
function jinjaContext<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  const obj = value as unknown as object;
  if (seen.has(obj)) {
    return value;
  }
  seen.add(obj);
  if (Array.isArray(value)) {
    for (const item of value) {
      jinjaContext(item, seen);
    }
    return value;
  }
  const proto = Object.getPrototypeOf(obj);
  if (proto === Object.prototype || proto === null) {
    const record = value as unknown as Record<string, unknown>;
    if (!Object.hasOwn(record, "get")) {
      Object.defineProperty(record, "get", { value: _DICT_GET, enumerable: false });
    }
    if (!Object.hasOwn(record, "items")) {
      Object.defineProperty(record, "items", { value: _DICT_ITEMS, enumerable: false });
    }
    for (const v of Object.values(record)) {
      jinjaContext(v, seen);
    }
  }
  return value;
}

function installArrayAppend(): void {
  // ponytail: non-enumerable Array.prototype patch so `{% set x = [] %}` +
  // `{% do x.append(y) %}` works; swap for a template preprocessor only if
  // this ever collides with another `append`.
  if (!Object.hasOwn(Array.prototype, "append")) {
    Object.defineProperty(Array.prototype, "append", {
      value: function append(this: unknown[], item: unknown): void {
        this.push(item);
      },
      enumerable: false,
      writable: true,
      configurable: true,
    });
  }
}

/** Create and return a nunjucks `Environment` (jinja2-parity settings). */
function getNunjucksEnv(): nunjucks.Environment {
  installArrayAppend();
  const templatesDir = path.join(sourceInfraRoot(), "templates");
  if (!fs.existsSync(templatesDir) || !fs.statSync(templatesDir).isDirectory()) {
    fs.mkdirSync(templatesDir, { recursive: true });
  }
  const env = new nunjucks.Environment(new JinjaCompatLoader(templatesDir), {
    autoescape: false,
  });
  env.addExtension("do", new DoExtension());
  env.addGlobal("__truthy", jinjaTruthy);
  env.addGlobal("container_of", containerOf);
  // jinja `map(attribute='name')` — the only form the templates use.
  env.addFilter("map", (arr: Array<Record<string, unknown>> | null, kwargs: unknown) => {
    const attr = isDict(kwargs) ? kwargs["attribute"] : undefined;
    return (arr ?? []).map((item) => (attr === undefined ? item : item[String(attr)]));
  });
  return env;
}

/** getTemplate, or `null` on TemplateNotFound (any other error propagates). */
function getTemplateOrNull(env: nunjucks.Environment, name: string): nunjucks.Template | null {
  try {
    return env.getTemplate(name);
  } catch (err) {
    if (err instanceof Error && /template not found/i.test(err.message)) {
      return null;
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------

function composeHeader(feature: string, source: string): string {
  return (
    `# Werkmeister docker-compose for feature: ${feature}\n` +
    `# Generated by: ${source}\n` +
    "# Regenerated by `werkmeister feature up` whenever stale; do not hand-edit.\n" +
    "#\n" +
    "# Run from workspace root:\n" +
    "#   docker compose up -d --build   (start)\n" +
    "#   docker compose down            (stop)\n" +
    "#   docker compose logs -f         (tail logs)\n" +
    "#   docker compose ps              (status)\n" +
    "#\n"
  );
}

/** Return `[workspaceRoot, outPath]` for the generated compose file. */
function resolveComposeOutPath(
  feature: string,
  workspaceOverride: string | null | undefined,
): [string, string] {
  const workspaceRoot = resolveWorkspace(feature, workspaceOverride);
  fs.mkdirSync(workspaceRoot, { recursive: true });
  return [workspaceRoot, path.join(workspaceRoot, COMPOSE_FILE)];
}

/**
 * Seed workspace metadata into `<workspace>/.env`, keeping existing keys.
 *
 * `init-workspace` calls this before the generator runs. It must preserve
 * like `writeWorkspaceEnv` does: this write lands first, so anything it
 * drops is already gone by the time the generator reads the file back to
 * preserve it.
 */
export function seedWorkspaceMetadataEnv(envPath: string, meta: Record<string, string>): void {
  // One line per key: a multi-line value (a distilled description) would end the entry early.
  const body = Object.entries(meta)
    .map(
      ([k, v]) =>
        `${k}=${quoteEnvValue(
          String(v)
            .replace(/\s*\n\s*/g, " ")
            .trim(),
        )}\n`,
    )
    .join("");
  fs.writeFileSync(envPath, preservedEnvMetadata(envPath, new Set(Object.keys(meta))) + body);
}

/**
 * Return a header of workspace-metadata env lines preserved across regen.
 *
 * Reads `<workspace>/.env` if it exists and returns any non-comment
 * `key=value` lines whose key is not in *generatedKeys*. The header is
 * formatted ready to prepend to a freshly generated .env body.
 */
function preservedEnvMetadata(envPath: string, generatedKeys: Set<string>): string {
  let existing: string;
  try {
    if (!fs.statSync(envPath).isFile()) {
      return "";
    }
    existing = fs.readFileSync(envPath, "utf8");
  } catch {
    return "";
  }
  const preserved: string[] = [];
  for (const line of existing.split("\n")) {
    const stripped = line.trim();
    if (!stripped || stripped.startsWith("#") || !stripped.includes("=")) {
      continue;
    }
    const key = stripped.slice(0, stripped.indexOf("=")).trim();
    if (!generatedKeys.has(key)) {
      preserved.push(line);
    }
  }
  if (preserved.length === 0) {
    return "";
  }
  return "# Workspace metadata (preserved across regeneration)\n" + preserved.join("\n") + "\n\n";
}

/**
 * Look up the `k8s-forwards` container listen-port for a service.
 *
 * Reads `k8s_forward_port` from the service definition in services.yaml —
 * the single source of truth for the 9000-range port a remote service is
 * reached on (`k8s-forwards:<port>`). Returns `null` when the service has
 * no forward (e.g. storybook), which callers treat as unresolvable.
 *
 * `portsConfig` is retained for signature stability but no longer read
 * (the former `ports.yaml k8s_forwards` map was folded into services.yaml).
 */
function k8sPortForService(
  serviceName: string,
  servicesConfig: ServicesConfig,
  _portsConfig: Record<string, unknown>,
): number | null {
  const svcDef = servicesConfig[serviceName] ?? {};
  if (
    isDict(svcDef) &&
    svcDef["k8s_forward_port"] !== null &&
    svcDef["k8s_forward_port"] !== undefined
  ) {
    return Number(svcDef["k8s_forward_port"]);
  }
  return null;
}

/** Single-quote a value for an error message. */
function quoted(value: string): string {
  return `'${value}'`;
}

/** `<SVC>_URL` / `_HOST` / `_PORT` pointing at *svcName*'s container on the feature network. */
function containerUrlVars(svcName: string, svcDef: ServiceEntry): Record<string, string> {
  const envPrefix = svcName.toUpperCase().replace(/-/g, "_");
  const internalPort = svcDef["internal_port"] ?? 3000;
  return {
    [`${envPrefix}_URL`]: `http://${svcName}:${internalPort}`,
    [`${envPrefix}_HOST`]: svcName,
    [`${envPrefix}_PORT`]: String(internalPort),
  };
}

/**
 * `<SVC>_URL` / `_HOST` / `_PORT` for every service a feature can reach: a
 * local sibling by its Docker DNS alias, else its `baseline_upstream`, else its
 * k8s forward. A service with none of the three gets no vars.
 */
function serviceUrlVars(
  localServices: string[],
  servicesConfig: ServicesConfig,
  portsConfig: Record<string, unknown>,
): Record<string, string> {
  const urls: Record<string, string> = {};
  for (const svcName of Object.keys(servicesConfig).sort()) {
    const svcDef = servicesConfig[svcName] ?? {};
    if (!isDict(svcDef)) {
      continue;
    }
    const envPrefix = svcName.toUpperCase().replace(/-/g, "_");
    if (localServices.includes(svcName)) {
      Object.assign(urls, containerUrlVars(svcName, svcDef));
      continue;
    }
    const baseline = baselineUpstream(svcName, svcDef);
    if (baseline) {
      urls[`${envPrefix}_URL`] = `http://${baseline.host}:${baseline.port}`;
      urls[`${envPrefix}_HOST`] = baseline.host;
      urls[`${envPrefix}_PORT`] = String(baseline.port);
      continue;
    }
    const k8sPort = k8sPortForService(svcName, servicesConfig, portsConfig);
    if (k8sPort) {
      urls[`${envPrefix}_URL`] = `http://k8s-forwards:${k8sPort}`;
      urls[`${envPrefix}_HOST`] = "k8s-forwards";
      urls[`${envPrefix}_PORT`] = String(k8sPort);
    }
  }

  return avoidComposeEnvShadowing(urls, localServices, servicesConfig);
}

/**
 * Replace `{service-name}` placeholders in environment values.
 *
 * If the referenced service is running locally, use its Docker network alias
 * and internal port.  Otherwise use its `baseline_upstream` when set, else the
 * `k8s-forwards` container with the appropriate port.
 *
 * Note: this pattern is distinct from the `${ENV_VAR}` shell-interpolation
 * syntax also used in services.yaml (e.g. `"${GITHUB_AUTH_TOKEN}"`) -- the
 * negative lookbehind below excludes any `{...}` immediately preceded by
 * `$` so shell-style env references are left untouched.
 */
function resolveServiceRefs(
  value: string,
  localServices: string[],
  servicesConfig: ServicesConfig,
  portsConfig: Record<string, unknown>,
): string {
  return value.replace(/(?<!\$)\{([a-zA-Z0-9_-]+)\}/g, (_match, svcName: string) => {
    const svcDef = servicesConfig[svcName] ?? {};
    if (!isDict(svcDef)) {
      throw new Error(
        `Cannot resolve {${svcName}} in ${quoted(value)}: ` +
          `${quoted(svcName)} is not a known service in services.yaml`,
      );
    }

    if (localServices.includes(svcName)) {
      // Use Docker network alias + internal port
      const internalPort = svcDef["internal_port"] ?? 3000;
      return `${svcName}:${internalPort}`;
    }
    const baseline = baselineUpstream(svcName, svcDef);
    if (baseline) {
      return `${baseline.host}:${baseline.port}`;
    }
    // Use k8s-forwards container on the shared Docker network
    const k8sPort = k8sPortForService(svcName, servicesConfig, portsConfig);
    if (k8sPort) {
      return `k8s-forwards:${k8sPort}`;
    }
    throw new Error(
      `Cannot resolve {${svcName}} in ${quoted(value)}: ` +
        `${quoted(svcName)} is not local and has neither baseline_upstream nor k8s_forward_port in services.yaml`,
    );
  });
}

// ---------------------------------------------------------------------------
// Docker Compose generation
// ---------------------------------------------------------------------------

/**
 * Read a dict-valued *field* from `.werkmeister/workspace.yml` under *workspaceRoot*.
 *
 * Absent field, missing or malformed file -> `{}` so workspaces that have not
 * opted in render identically.
 */
function loadWorkspaceDict(workspaceRoot: string, field: string): Record<string, unknown> {
  const configPath = path.join(dotDir(workspaceRoot), "workspace.yml");
  let text: string;
  try {
    if (!fs.statSync(configPath).isFile()) {
      return {};
    }
    text = fs.readFileSync(configPath, "utf8");
  } catch {
    return {};
  }
  let data: unknown;
  try {
    data = YAML.parse(text);
  } catch {
    return {};
  }
  const value = isDict(data) && field in data ? data[field] : {};
  return isDict(value) ? value : {};
}

/**
 * Per-workspace dev-link bind mounts from `.werkmeister/workspace.yml`.
 *
 * Maps service name -> list of `"host:container[:ro]"` specs (same grammar
 * as services.yaml `extra_volumes`), letting a workspace mount a locally
 * built package over its `node_modules` copy without editing the global
 * service registry (PROJ-1897 — see .werkmeister/notes/008).
 */
function loadDevLinks(workspaceRoot: string): Record<string, string[]> {
  return loadWorkspaceDict(workspaceRoot, "dev_links") as Record<string, string[]>;
}

/** Per-workspace env overrides from `.werkmeister/workspace.yml` (`env_vars:`). */
export function loadWorkspaceEnvVars(workspaceRoot: string): Record<string, string> {
  const envVars: Record<string, string> = {};
  for (const [key, value] of Object.entries(loadWorkspaceDict(workspaceRoot, "env_vars"))) {
    // A bare `KEY:` parses as null; "null" would silently override a real secret.
    if (value != null) {
      envVars[key] = String(value);
    }
  }
  return envVars;
}

/**
 * SW-34: the rest of the checked-out repos' services, which compose.yml puts
 * behind the `on-demand` profile so the PR gate (or `feature up --service`) can
 * start one for a repo with no container running.
 */
export function onDemandServices(
  servicesConfig: Record<string, unknown>,
  localServices: string[],
  workspaceRoot: string,
): string[] {
  return Object.entries(servicesConfig)
    .filter(
      ([name, def]) =>
        !localServices.includes(name) &&
        isDict(def) &&
        Boolean(def["repo"]) &&
        fs.existsSync(repoDir(workspaceRoot, String(def["repo"]))),
    )
    .map(([name]) => name)
    .sort();
}

/**
 * SW-942: *localServices* plus the checked-out services they `depends_on`, transitively.
 * Compose refuses a non-profiled service that depends on a profiled one, so such a
 * dependency is local: it renders, gets its env file and starts with them.
 */
function withLocalDeps(
  localServices: string[],
  servicesConfig: Record<string, unknown>,
  workspaceRoot: string,
): string[] {
  const candidates = onDemandServices(servicesConfig, localServices, workspaceRoot);
  const out = [...localServices];
  for (let i = 0; i < out.length; i++) {
    const def = servicesConfig[out[i] as string];
    const deps = isDict(def) && Array.isArray(def["depends_on"]) ? def["depends_on"] : [];
    for (const dep of deps) if (candidates.includes(dep) && !out.includes(dep)) out.push(dep);
  }
  return out;
}

/**
 * SW-110: two checked-out repos whose fragments share a `node_modules_volume`
 * name would mount one volume, and one repo's install breaks the other's tree.
 * On such a clash the name gets the repo (`<repo>-<vol>`); otherwise it is
 * kept, so a workspace keeps its installed volume. Returns copies.
 */
export function repoScopedNodeModules(
  [services, setups]: [ServicesConfig, ServicesConfig],
  workspaceRoot: string,
): [ServicesConfig, ServicesConfig] {
  const here = (def: unknown): def is ServiceEntry =>
    isDict(def) &&
    Boolean(def["repo"]) &&
    Boolean(def["node_modules_volume"]) &&
    fs.existsSync(repoDir(workspaceRoot, String(def["repo"])));
  const reposOf = new Map<string, Set<string>>();
  for (const def of [...Object.values(services), ...Object.values(setups)]) {
    if (!here(def)) continue;
    const vol = String(def["node_modules_volume"]);
    reposOf.set(vol, (reposOf.get(vol) ?? new Set()).add(String(def["repo"])));
  }
  const scope = (defs: ServicesConfig): ServicesConfig =>
    Object.fromEntries(
      Object.entries(defs).map(([name, def]) => [
        name,
        here(def) && (reposOf.get(String(def["node_modules_volume"]))?.size ?? 0) > 1
          ? { ...def, node_modules_volume: `${def["repo"]}-${def["node_modules_volume"]}` }
          : def,
      ]),
    );
  return [scope(services), scope(setups)];
}

/**
 * SW-955: a bare `extra_volumes` name is one `<feature>-<name>` volume for every container naming it.
 * Caches share one on purpose (`tools`, `node-modules`), but a sidecar's is its data dir, and two
 * servers on one data dir corrupt it: so a sidecar's named volume may not be mounted by anything else,
 * unless the sidecar only reads it (`:ro`).
 *
 * SW-1233: a sidecar is also a `services:` key and a container_name, so its name may be neither another
 * service's sidecar nor a rendered service or setup service.
 */
function refuseSharedSidecarVolumes(services: ServiceEntry[], setups: ServicesConfig): void {
  const mounters = new Map<string, Set<string>>();
  const sidecarOf = new Map<string, string>();
  const rendered = new Map<string, string>();
  for (const svc of services) {
    rendered.set(String(svc["name"]), "service");
    if (typeof svc["setup_service"] === "string")
      rendered.set(svc["setup_service"], "setup service");
  }
  const add = (
    container: string,
    def: { extra_volumes?: unknown; node_modules_volume?: unknown },
    sidecar = false,
  ) => {
    const vols = [...(Array.isArray(def.extra_volumes) ? def.extra_volumes : [])];
    if (typeof def.node_modules_volume === "string") vols.push(def.node_modules_volume);
    for (const vol of vols) {
      const name = String(vol).split(":")[0] ?? "";
      if (!name || name.includes("/") || name.startsWith(SHARED_VOLUME_MARKER)) continue;
      // A sidecar that only reads it (nginx serving a build) can't corrupt the writer's data.
      if (sidecar && String(vol).endsWith(":ro")) continue;
      mounters.set(name, (mounters.get(name) ?? new Set()).add(container));
    }
  };
  for (const svc of services) {
    add(String(svc["name"]), svc);
    const setup = svc["setup_service"];
    if (typeof setup === "string" && isDict(setups[setup])) add(setup, setups[setup]);
    for (const [name, extra] of Object.entries(svc["extra_services"] ?? {})) {
      const of = String(svc["name"]);
      if (rendered.has(name))
        throw new Error(
          `Sidecar ${quoted(name)} of ${of} has the name of ${rendered.get(name)} ${name}: each sidecar ` +
            "is its own compose service and container. Rename the sidecar in services.yaml.",
        );
      if (sidecarOf.has(name))
        throw new Error(
          `Sidecar ${quoted(name)} is declared by ${sidecarOf.get(name)} and ${of}: each sidecar is ` +
            "its own compose service and container. Give each service's sidecar its own name in services.yaml.",
        );
      sidecarOf.set(name, of);
      if (isDict(extra)) add(name, extra, true);
    }
  }
  for (const [vol, who] of mounters) {
    if (who.size < 2 || ![...who].some((c) => sidecarOf.has(c))) continue;
    const named = [...who].map((c) =>
      sidecarOf.has(c) ? `${c} (sidecar of ${sidecarOf.get(c)})` : c,
    );
    throw new Error(
      `Named volume ${quoted(vol)} is mounted by ${named.join(", ")}: a bare extra_volumes name is ` +
        `one <feature>-${vol} volume for every container that names it, so they would share one data dir. ` +
        "Give each sidecar's volume its own name in services.yaml.",
    );
  }
}

/**
 * Render the compose file for *feature* without writing it.
 *
 * Split out from `generateFeatureCompose` so a caller can compare the current
 * registry's output against what is already on disk. *source* only names the
 * command in the header comment; *kind* reports which of the two generation
 * paths produced the body (template, or the built-in fallback).
 */
function renderFeatureCompose(
  feature: string,
  slot: number,
  requested: string[],
  config: RegistryConfig | null,
  workspaceOverride: string | null,
  source: string,
): [outPath: string, content: string, kind: string] {
  const [registryServices, portsConfig] = resolveServicesAndPorts(config);
  const [workspaceRoot, outPath] = resolveComposeOutPath(feature, workspaceOverride);
  const [servicesConfig, cachedSetups] = repoScopedNodeModules(
    applyCaches(
      registryServices,
      config && "setup_services" in config ? (config["setup_services"] ?? {}) : loadSetupServices(),
      config && "archetypes" in config ? (config["archetypes"] ?? {}) : loadArchetypes(),
      config && "caches" in config ? (config["caches"] ?? {}) : loadCaches(),
      workspaceRoot,
    ),
    workspaceRoot,
  );
  const devLinks = loadDevLinks(workspaceRoot);
  const header = composeHeader(feature, source);
  const localServices = withLocalDeps(requested, servicesConfig, workspaceRoot);

  // Try template first
  const jinjaEnv = getNunjucksEnv();
  const template = getTemplateOrNull(jinjaEnv, "docker-compose.feature.yml.njk");
  if (template) {
    const [portStart] = getPortRange(slot);
    const onDemand = onDemandServices(servicesConfig, localServices, workspaceRoot);
    // Build rich service objects for the template
    const svcObjects: ServiceEntry[] = [];
    for (const svcName of [...[...localServices].sort(), ...onDemand]) {
      const svcDef = servicesConfig[svcName] ?? {};
      if (!isDict(svcDef)) {
        continue;
      }
      const svcObj: ServiceEntry = { ...svcDef };
      svcObj["name"] = svcName;
      svcObj["on_demand"] = onDemand.includes(svcName);
      setdefault(svcObj, "port_offset", 0);
      setdefault(svcObj, "internal_port", 3000);
      setdefault(svcObj, "setup_service", null);
      setdefault(svcObj, "node_modules_volume", null);
      setdefault(svcObj, "extra_volumes", []);
      svcObj["dev_links"] = devLinks[svcName] ?? [];
      setdefault(svcObj, "environment", {});
      // Resolve {service-name} placeholders in env values; an on-demand service's checked-out deps start with it (SW-956).
      const reachable = [
        ...localServices,
        ...withLocalDeps([svcName], servicesConfig, workspaceRoot).slice(1),
      ];
      const resolvedEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(svcObj["environment"] as Record<string, string>)) {
        resolvedEnv[k] = resolveServiceRefs(v, reachable, servicesConfig, portsConfig);
      }
      svcObj["environment"] = resolvedEnv;
      setdefault(svcObj, "command", null);
      setdefault(svcObj, "memory_limit", "2G");
      setdefault(svcObj, "memory_reservation", "512M");
      setdefault(svcObj, "cpus", DEFAULT_CPUS);
      if (svcObj["extra_services"]) {
        // The template reads each sidecar's `cpus` unguarded. Its probe reads as a service's (SW-1056);
        // unset stays the Redis probe sidecars began with (SW-933).
        svcObj["extra_services"] = Object.fromEntries(
          Object.entries(svcObj["extra_services"]).map(([n, e]) => {
            const extra = e as { health_endpoint?: string | null; internal_port?: number };
            return [
              n,
              {
                cpus: DEFAULT_CPUS,
                ...extra,
                healthcheck_test: JSON.stringify([
                  "CMD-SHELL",
                  composeHealthcheck(
                    extra.health_endpoint ?? "redis",
                    // A bare pg_isready checked 5432 before SW-1056; the template's port default is Redis's.
                    extra.internal_port ?? SIDECAR_PORTS[extra.health_endpoint ?? ""] ?? 6379,
                  ),
                ]),
              },
            ];
          }),
        );
      }
      svcObj["health_endpoint"] = healthEndpointOf(svcObj);
      svcObj["healthcheck_test"] = JSON.stringify([
        "CMD-SHELL",
        composeHealthcheck(svcObj["health_endpoint"], svcObj["internal_port"]),
      ]);
      setdefault(svcObj, "extra_services", null);
      setdefault(svcObj, "depends_on", []);
      // The template's host paths are <workspace_path>/<repo_rel>: code/<repo> or <repo>.
      svcObj["repo_rel"] = svcObj["repo"] ? repoRel(workspaceRoot, svcObj["repo"]) : "";
      svcObj["worktree_gitdir"] = resolveWorktreeGitdir(
        svcObj["repo"] ? repoDir(workspaceRoot, svcObj["repo"]) : workspaceRoot,
      );
      svcObjects.push(svcObj);
    }
    let setupConfigs: ServicesConfig = cachedSetups;
    // Copy + annotate each setup config with its worktree gitdir (if the
    // repo checkout is a linked worktree) so the template can mount it.
    setupConfigs = Object.fromEntries(
      Object.entries(setupConfigs).map(([name, cfg]) => [
        name,
        {
          // Setup configs never went through the `setdefault` pass the services
          // above get, but the template dereferences these unguarded: a missing
          // memory_limit renders `memory:` with no value (likewise `cpus:`) and compose rejects the
          // whole file. `image` is not here — the template's own `| default`
          // covers it.
          memory_limit: "2G",
          memory_reservation: "512M",
          cpus: DEFAULT_SETUP_CPUS,
          extra_volumes: [],
          // One-shot: dependents wait on service_completed_successfully, never
          // on health, but the template emits the healthcheck unconditionally.
          healthcheck: "true",
          ...cfg,
          repo_rel: cfg["repo"] ? repoRel(workspaceRoot, cfg["repo"]) : "",
          worktree_gitdir: resolveWorktreeGitdir(
            cfg["repo"] ? repoDir(workspaceRoot, cfg["repo"]) : workspaceRoot,
          ),
        },
      ]),
    );
    refuseSharedSidecarVolumes(svcObjects, setupConfigs);
    let rendered = template.render(
      jinjaContext({
        feature_name: feature,
        slot,
        base_port: portStart,
        local_services: svcObjects,
        services_config: servicesConfig,
        idle_types: IDLE_SERVICE_TYPES,
        setup_configs: setupConfigs,
        ports_config: portsConfig,
        workspace_path: workspaceRoot,
        werkmeister_root: sandboxRoot(),
        get_service_port: getServicePort,
        k8s_port_for_service: (s: string) => k8sPortForService(s, servicesConfig, portsConfig),
      }),
    );
    // Collapse runs of 3+ blank lines left behind by template logic blocks.
    rendered = rendered.replace(/\n{3,}/g, "\n\n");
    return [outPath, header + rendered, "template"];
  }
  warn(
    "Template 'docker-compose.feature.yml.njk' not found -- " +
      "falling back to built-in compose generation",
  );

  // ---- Programmatic generation -----------------------------------------
  getPortRange(slot);
  const networkName = projectName(feature);

  const compose: {
    name: string;
    networks: Record<string, unknown>;
    services: Record<string, unknown>;
    volumes?: Record<string, { name: string; external?: boolean }>;
  } = {
    name: projectName(feature),
    networks: {
      [`feature-${feature}`]: {
        name: networkName,
        driver: "bridge",
      },
      "shared-network": {
        external: true,
        name: "werkmeister-shared",
      },
    },
    services: {},
  };

  // Collect named volumes that need per-feature isolation
  const namedVolumes: Record<string, { name: string; external?: boolean }> = {};

  const sortedServices = [...localServices].sort();
  for (let idx = 0; idx < sortedServices.length; idx++) {
    const svcName = sortedServices[idx];
    const svcDef = servicesConfig[svcName] ?? {};
    if (!isDict(svcDef)) {
      continue;
    }

    const repo = svcDef["repo"] ?? "";
    const svcPath = svcDef["path"] ?? ".";
    const portOffset = svcDef["port_offset"] ?? idx;
    const internalPort = svcDef["internal_port"] ?? 3000;
    const hostPort = getServicePort(slot, portOffset);

    const repoPath = repo ? repoDir(workspaceRoot, repo) : workspaceRoot;
    const contextPath = repoPath;
    let dockerfile = svcDef["dockerfile"] ?? "Dockerfile";
    if (svcPath && svcPath !== "." && svcPath !== "/") {
      dockerfile = `${svcPath}/${dockerfile}`;
    }

    // Build environment: local services use Docker DNS aliases,
    // remote services use the k8s-forwards container
    const environment: Record<string, string> = {
      NODE_ENV: "development",
      WERKMEISTER_FEATURE: feature,
      WERKMEISTER_SLOT: String(slot),
    };

    for (const [otherSvc, otherDef] of Object.entries(servicesConfig)) {
      if (!isDict(otherDef)) {
        continue;
      }
      const envPrefix = otherSvc.toUpperCase().replace(/-/g, "_");
      if (localServices.includes(otherSvc)) {
        const otherInternalPort = otherDef["internal_port"] ?? 3000;
        environment[`${envPrefix}_URL`] = `http://${otherSvc}:${otherInternalPort}`;
      } else {
        const k8sPort = k8sPortForService(otherSvc, servicesConfig, portsConfig);
        if (k8sPort) {
          environment[`${envPrefix}_URL`] = `http://k8s-forwards:${k8sPort}`;
        }
      }
    }

    const serviceEntry: Record<string, unknown> = {
      build: {
        context: contextPath,
        dockerfile,
        target: "development",
      },
      container_name: containerOf(feature, svcName),
      labels: {
        "com.werkmeister.feature": feature,
        "com.werkmeister.slot": String(slot),
        "com.werkmeister.service": svcName,
        "com.werkmeister.role": "app",
      },
      ports: [`${hostPort}:${internalPort}`],
      environment,
      networks: {
        [`feature-${feature}`]: { aliases: [svcName] },
        "shared-network": { aliases: [`${feature}-${svcName}`] },
      },
      restart: "unless-stopped",
      deploy: { resources: { limits: { cpus: String(svcDef["cpus"] ?? DEFAULT_CPUS) } } },
    };

    // Volume mounts — per-feature named volumes for node_modules/caches,
    // bind mounts for source code hot-reload
    const volumes: string[] = [];

    // node_modules volume (per-feature to avoid cross-feature corruption)
    const nodeModulesVol = svcDef["node_modules_volume"];
    if (nodeModulesVol) {
      const prefixed = `${feature}-${nodeModulesVol}`;
      volumes.push(`${prefixed}:/app/node_modules`);
      namedVolumes[prefixed] = { name: prefixed };
    }

    // Extra named volumes (caches, etc.) — per-feature prefixed
    for (const volSpec of svcDef["extra_volumes"] ?? []) {
      const parts = (volSpec as string).split(":");
      const volName = parts[0];
      if (volName.includes("/")) {
        // Host bind mount (e.g., "${REPO}/.git:/app/.git:ro") — resolve variables
        let resolved = (volSpec as string).split("${WORKSPACE}").join(workspaceRoot);
        resolved = resolved.split("${REPO}").join(repoPath);
        resolved = resolved.split("${WERKMEISTER_ROOT}").join(sandboxRoot());
        volumes.push(resolved);
      } else if (volName.startsWith(SHARED_VOLUME_MARKER)) {
        // Shared by every feature — unprefixed and external, so this feature's
        // `down --volumes` leaves it; ensureSharedVolumes() creates it before `up`
        const shared = volName.slice(SHARED_VOLUME_MARKER.length);
        volumes.push(`${shared}:${parts.slice(1).join(":")}`);
        namedVolumes[shared] = { name: shared, external: true };
      } else {
        // Named volume — prefix with feature name
        const prefixed = `${feature}-${volName}`;
        const rest = parts.slice(1).join(":");
        volumes.push(`${prefixed}:${rest}`);
        namedVolumes[prefixed] = { name: prefixed };
      }
    }

    // Per-workspace dev-links (note 008): mount a locally built package over
    // its node_modules copy. Always host bind mounts (left side has a "/"),
    // so only variable substitution applies — no named-volume branch.
    for (const volSpec of devLinks[svcName] ?? []) {
      let resolved = volSpec.split("${WORKSPACE}").join(workspaceRoot);
      resolved = resolved.split("${REPO}").join(repoPath);
      resolved = resolved.split("${WERKMEISTER_ROOT}").join(sandboxRoot());
      volumes.push(resolved);
    }

    // Source code bind mount for hot-reload
    if (svcPath && svcPath !== "." && svcPath !== "/") {
      const srcMount = path.join(repoPath, svcPath, "src");
      volumes.push(`${srcMount}:/app/src`);
    } else if (repo) {
      const srcMount = path.join(repoPath, "src");
      volumes.push(`${srcMount}:/app/src`);
    }

    if (volumes.length > 0) {
      serviceEntry["volumes"] = volumes;
    }

    // Service dependencies (setup service + local runtime dependencies).
    // One-shot setup containers must run to completion; long-running service
    // deps must be up AND healthy. Using service_completed_successfully on a
    // server that never exits leaves the dependent stuck in `Created`.
    const allDeps: Record<string, Record<string, string>> = {};
    // ponytail: this fallback emits the depends_on but never renders the setup
    // container itself, so a config using setup_service only generates correctly
    // through the template (which ships with the CLI, so this path is a broken-
    // install warning). Render setup services here too if it becomes reachable.
    if (svcDef["setup_service"]) {
      allDeps[svcDef["setup_service"]] = { condition: "service_completed_successfully" };
    }
    // Only include dependencies that are local services or extra_services
    for (const dep of svcDef["depends_on"] ?? []) {
      let depIsLocal = false;
      // Check if dependency is a local service
      if (localServices.includes(dep)) {
        depIsLocal = true;
      } else {
        // Check if dependency is an extra_service of a local service
        for (const otherSvc of localServices) {
          const otherDef = servicesConfig[otherSvc] ?? {};
          if (isDict(otherDef) && otherDef["extra_services"]?.[dep]) {
            depIsLocal = true;
            break;
          }
        }
      }
      if (depIsLocal && !(dep in allDeps)) {
        allDeps[dep] = { condition: "service_healthy" };
      }
    }
    if (Object.keys(allDeps).length > 0) {
      serviceEntry["depends_on"] = allDeps;
    }

    compose["services"][svcName] = serviceEntry;
  }

  // Declare all per-feature named volumes at top level
  if (Object.keys(namedVolumes).length > 0) {
    compose["volumes"] = namedVolumes;
  }

  // Write as YAML prefixed with the workspace header. indentSeq/singleQuote
  // keep the block-style shape the generated compose files already have.
  const body = YAML.stringify(compose, { indentSeq: false, singleQuote: true });
  return [outPath, header + body, "built-in"];
}

/** The port a sidecar with no `internal_port` is probed on, by `health_endpoint`; any other gets Redis's. */
const SIDECAR_PORTS: Record<string, number> = { postgres: 5432, mysql: 3306 };

/**
 * The compose healthcheck shell command for a service's resolved `health_endpoint`, the probe
 * the gate's baseline row runs (SW-940): `""` a TCP connect, `postgres` / `redis` / `mysql` their
 * handshake, a path an HTTP GET answering below 500. `$` is doubled for compose.
 *
 * shortcut: an image without the probe's tool (nc/bash, pg_isready, redis-cli, mysqladmin/mariadb-admin,
 * curl) passes, as every healthcheck did before; give such an image the tool, or a probe in its own command, to check it.
 */
export function composeHealthcheck(health: string, port?: number | string): string {
  const when = (tool: string, cmd: string) =>
    `if command -v ${tool} >/dev/null; then ${cmd}; else true; fi`;
  if (health === "")
    return `if command -v nc >/dev/null; then nc -z 127.0.0.1 ${port}; elif command -v bash >/dev/null; then bash -c '</dev/tcp/127.0.0.1/${port}'; fi`;
  if (health === "postgres") return when("pg_isready", `pg_isready -q -h 127.0.0.1 -p ${port}`);
  if (health === "redis") return when("redis-cli", `redis-cli -p ${port} ping | grep -q PONG`);
  if (health === "mysql") {
    // `ping` passes without a login. mariadb:11 has only the mariadb-admin name.
    const ping = (tool: string) => `${tool} ping -h 127.0.0.1 -P ${port} --silent`;
    return `if command -v mysqladmin >/dev/null; then ${ping("mysqladmin")}; elif command -v mariadb-admin >/dev/null; then ${ping("mariadb-admin")}; fi`;
  }
  return when(
    "curl",
    `c=$$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:${port}${health}"); [ "$$c" -ge 100 ] && [ "$$c" -lt 500 ]`,
  );
}

/**
 * Generate `<workspace>/compose.yml` for *feature*.
 *
 * Returns the path to the generated workspace compose file.
 */
export function generateFeatureCompose(
  feature: string,
  slot: number,
  localServices: string[],
  config: RegistryConfig | null = null,
  workspaceOverride: string | null = null,
  source = "werkmeister CLI",
): string {
  refuseInsideContainer(COMPOSE_FILE);
  const [outPath, content, kind] = renderFeatureCompose(
    feature,
    slot,
    localServices,
    config,
    workspaceOverride,
    source,
  );
  fs.writeFileSync(outPath, content);
  success(`Generated compose (${kind}): ${outPath}`);
  return outPath;
}

/**
 * Report whether `<workspace>/compose.yml` still matches the registry.
 *
 * `werkmeister feature up` only ever *reads* the compose file, so a registry edit made
 * after `init-workspace` ran is invisible until a container fails on config
 * that no longer exists. The `# Generated by:` line is masked because it
 * records the command that wrote the file, not anything about its content.
 *
 * Not free of side effects despite the name: rendering resolves the output
 * path, which creates the workspace directory if it is missing.
 */
export function isFeatureComposeStale(
  feature: string,
  slot: number,
  localServices: string[],
  config: RegistryConfig | null,
  workspaceOverride: string | null,
): boolean {
  const [outPath, content] = renderFeatureCompose(
    feature,
    slot,
    localServices,
    config,
    workspaceOverride,
    "werkmeister CLI",
  );
  const maskSource = (text: string) => text.replace(/^# Generated by: .*$/m, "");
  try {
    return maskSource(fs.readFileSync(outPath, "utf8")) !== maskSource(content);
  } catch {
    return false;
  }
}

/** Beside compose.yml, so its relative `env_file:` paths resolve the same. */
export const GATE_COMPOSE_FILE = "compose.gate.yml";

/**
 * Render *feature*'s compose from *services* (a branch's own registry) into
 * `<workspace>/compose.gate.yml` and return the services whose entry differs from
 * compose.yml's: their running containers lack the branch's container settings (SW-118).
 */
export function renderGateCompose(
  feature: string,
  slot: number,
  localServices: string[],
  services: ServicesConfig,
  workspace: string,
): string[] {
  refuseInsideContainer(COMPOSE_FILE);
  const [outPath, content] = renderFeatureCompose(
    feature,
    slot,
    localServices,
    { services },
    workspace,
    "werkmeister pr gate",
  );
  type Doc = { services?: Record<string, unknown> } | null;
  const gate = (YAML.parse(content) as Doc)?.services ?? {};
  const current = (YAML.parse(fs.readFileSync(outPath, "utf8")) as Doc)?.services ?? {};
  fs.writeFileSync(path.join(path.dirname(outPath), GATE_COMPOSE_FILE), content);
  return Object.keys(gate).filter((s) => !isDeepStrictEqual(gate[s], current[s]));
}

// ---------------------------------------------------------------------------
// .env generation
// ---------------------------------------------------------------------------

// Suffix mapping used by `avoidComposeEnvShadowing` to rename
// auto-generated service URL keys that collide with per-service
// `environment:` overrides in the generated compose.yml.
const _BASE_SUFFIX_MAP: Record<string, string> = {
  _URL: "_BASE_URL",
  _HOST: "_BASE_HOST",
  _PORT: "_BASE_PORT",
};

/**
 * Rename any auto-generated service-URL key that a local service overrides
 * via its docker-compose `environment:` block, to a `*_BASE_*` form.
 *
 * Compose `environment:` always wins over `env_file: .env`. Before this
 * rename, a key like `REST_HELLO_URL` in `.env` was silently shadowed by a
 * consuming service's compose override, so the `.env` value was dead weight
 * inside the container and misleading to anyone reading `.env` to understand
 * what a service sees.
 *
 * The rename produces `REST_HELLO_BASE_URL` (etc.) in `.env`, keeping
 * the default value inspectable as a reference while leaving the service's
 * overridden `REST_HELLO_URL` unambiguous.
 */
function avoidComposeEnvShadowing(
  serviceUrls: Record<string, string>,
  localServices: string[],
  servicesConfig: ServicesConfig,
): Record<string, string> {
  const overriddenKeys = new Set<string>();
  for (const svcName of localServices) {
    const svcDef = servicesConfig[svcName] ?? {};
    if (isDict(svcDef)) {
      for (const key of Object.keys(svcDef["environment"] ?? {})) {
        overriddenKeys.add(key);
      }
    }
  }

  const renamed: Record<string, string> = {};
  for (const [key, value] of Object.entries(serviceUrls)) {
    if (overriddenKeys.has(key)) {
      let matched = false;
      for (const [suffix, newSuffix] of Object.entries(_BASE_SUFFIX_MAP)) {
        if (key.endsWith(suffix)) {
          renamed[key.slice(0, -suffix.length) + newSuffix] = value;
          matched = true;
          break;
        }
      }
      if (!matched) {
        renamed[key] = value;
      }
    } else {
      renamed[key] = value;
    }
  }
  return renamed;
}

/**
 * Generate `<workspace>/.env` for *feature*.
 *
 * Contains all service URLs, slot info, and shared environment variables
 * needed by the feature's containers; secrets go to per-service
 * `.env.<svc>` files instead (see `writeServiceSecretEnvs`). Workspace
 * metadata keys (e.g. `FEATURE`, `SERVICES`, `ISSUE_ID`, `TEST_PATH`) written
 * by `init-workspace` and not part of the generated body are preserved
 * across regeneration.
 */
export function generateFeatureEnv(
  feature: string,
  slot: number,
  requested: string[],
  config: RegistryConfig | null = null,
  workspaceOverride: string | null = null,
): string {
  const [servicesConfig, portsConfig] = resolveServicesAndPorts(config);
  const workspaceRoot = resolveWorkspace(feature, workspaceOverride);
  // The URL vars must point where compose runs each dependency (renderFeatureCompose).
  const localServices = withLocalDeps(requested, servicesConfig, workspaceRoot);
  fs.mkdirSync(workspaceRoot, { recursive: true });
  const outPath = path.join(workspaceRoot, ".env");
  const legacyEnv = path.join(workspaceRoot, "docker-compose.env");
  writeServiceSecretEnvs(workspaceRoot, localServices, servicesConfig);
  // Workspaces generated before per-service secret files have secrets in .env;
  // without dropping them, metadata preservation would keep them there forever.
  const secretKeys = Object.values(servicesConfig).flatMap((svcDef) =>
    isDict(svcDef) && Array.isArray(svcDef["secrets"]) ? svcDef["secrets"].map(String) : [],
  );

  // Try template
  const jinjaEnv = getNunjucksEnv();
  const template = getTemplateOrNull(jinjaEnv, "env.njk");
  if (template) {
    const [portStart] = getPortRange(slot);
    // Build service_urls and env_vars for the template
    // Rendered last so a workspace can override a generated service URL; secrets
    // get the same override in writeServiceSecretEnvs.
    const envVars = loadWorkspaceEnvVars(workspaceRoot);
    const serviceUrls = serviceUrlVars(localServices, servicesConfig, portsConfig);
    const rendered = template.render(
      jinjaContext({
        feature_name: feature,
        slot,
        base_port: portStart,
        service_urls: serviceUrls,
        env_vars: envVars,
      }),
    );
    writeWorkspaceEnv(outPath, rendered, legacyEnv, secretKeys);
    success(`Generated .env (template): ${outPath}`);
    return outPath;
  }
  warn("Template 'env.njk' not found -- " + "falling back to built-in .env generation");

  // ---- Programmatic generation -----------------------------------------
  const lines: string[] = [
    `# Auto-generated .env for feature: ${feature}`,
    `# Slot: ${slot}`,
    "",
    `WERKMEISTER_FEATURE=${feature}`,
    `WERKMEISTER_SLOT=${slot}`,
    `COMPOSE_PROJECT_NAME=${projectName(feature)}`,
    "",
    "# Service URLs",
  ];

  const fallbackUrls = serviceUrlVars(localServices, servicesConfig, portsConfig);
  for (const [key, value] of Object.entries(fallbackUrls)) {
    lines.push(`${key}=${value}`);
  }

  lines.push("");
  writeWorkspaceEnv(outPath, lines.join("\n") + "\n", legacyEnv, secretKeys);
  success(`Generated .env (built-in): ${outPath}`);
  return outPath;
}

/**
 * Write `<workspace>/.env.<svc>` for every local service: only the secrets that
 * service declares, as plain `KEY=value`. Secrets stay out of the shared `.env`
 * so each container sees only its own and two services can differ on one KEY.
 * Written even when empty because compose fails on a missing `env_file`.
 *
 * Also the URL vars of the service's own checked-out `depends_on`, at their containers: compose starts
 * those with it, but `.env` points an on-demand one at the cluster (SW-956). Loaded after `.env`, so
 * these win; a workspace's own `env_vars` still win over both.
 */
export function writeServiceSecretEnvs(
  workspaceRoot: string,
  requested: string[],
  servicesConfig: ServicesConfig,
): void {
  ensureGeneratedIgnored(workspaceRoot);
  const workspaceEnv = loadWorkspaceEnvVars(workspaceRoot);
  const { byService } = resolveSecrets(
    loadSecrets(getSecretsPath()),
    servicesConfig,
    withLocalDeps(requested, servicesConfig, workspaceRoot),
    workspaceEnv,
  );
  for (const [svcName, secretVars] of Object.entries(byService)) {
    const secrets: Record<string, string> = {};
    for (const dep of withLocalDeps([svcName], servicesConfig, workspaceRoot).slice(1))
      for (const [k, v] of Object.entries(containerUrlVars(dep, servicesConfig[dep] ?? {})))
        if (!(k in workspaceEnv)) secrets[k] = v;
    Object.assign(secrets, secretVars);
    const body = Object.keys(secrets)
      .sort()
      .map((key) => `${key}=${secrets[key]}\n`)
      .join("");
    fs.writeFileSync(path.join(workspaceRoot, `.env.${svcName}`), body, { mode: 0o600 });
  }
}

/**
 * Write a generated .env body to *outPath*, preserving workspace metadata.
 *
 * Any `key=value` lines that exist in the current `<workspace>/.env`
 * but are NOT produced by the generator (e.g. `FEATURE`, `SERVICES`,
 * `ISSUE_ID`, `TEST_PATH` written by `init-workspace`) are prepended
 * as a "Workspace metadata" header so they survive regeneration.
 * *droppedKeys* are neither generated nor preserved.
 *
 * A legacy `<workspace>/docker-compose.env` from previous CLI versions
 * is removed if found.
 */
function writeWorkspaceEnv(
  outPath: string,
  generatedBody: string,
  legacyEnv: string,
  droppedKeys: readonly string[],
): void {
  const generatedKeys = new Set<string>(droppedKeys);
  for (const line of generatedBody.split("\n")) {
    if (line.includes("=") && !line.trimStart().startsWith("#")) {
      generatedKeys.add(line.slice(0, line.indexOf("=")).trim());
    }
  }
  const header = preservedEnvMetadata(outPath, generatedKeys);
  fs.writeFileSync(outPath, header + generatedBody);
  let legacyIsFile = false;
  try {
    legacyIsFile = fs.statSync(legacyEnv).isFile();
  } catch {
    /* absent */
  }
  if (legacyIsFile) {
    fs.unlinkSync(legacyEnv);
    info(`Removed legacy ${path.basename(legacyEnv)}`);
  }
}

// ---------------------------------------------------------------------------
// Supergraph config generation
// ---------------------------------------------------------------------------

const _GRAPHQL_TYPES = new Set(["graphql-subgraph", "graphql", "subgraph", "federation"]);

/**
 * Generate `<workspace>/.werkmeister/supergraph-config.yml` for *feature*.
 *
 * Maps each GraphQL subgraph service to either its local port (if running
 * locally) or its k8s port-forward port.
 * Returns null and writes nothing when no service has a GraphQL type.
 */
export function generateSupergraphConfig(
  feature: string,
  _slot: number,
  localServices: string[],
  config: RegistryConfig | null = null,
  workspaceOverride: string | null = null,
): string | null {
  const [servicesConfig, portsConfig] = resolveServicesAndPorts(config);
  const workspaceRoot = resolveWorkspace(feature, workspaceOverride);
  const sandboxDir = dotDir(workspaceRoot);
  const outPath = path.join(sandboxDir, "supergraph-config.yml");

  // Federation is opt-in: no graphql-type service in the registry → no file
  // (and drop one left by an earlier run).
  const hasSubgraph = Object.values(servicesConfig).some(
    (d) => isDict(d) && _GRAPHQL_TYPES.has(d["type"] ?? ""),
  );
  if (!hasSubgraph) {
    fs.rmSync(outPath, { force: true });
    return null;
  }
  fs.mkdirSync(sandboxDir, { recursive: true });

  // Try template
  const jinjaEnv = getNunjucksEnv();
  const template = getTemplateOrNull(jinjaEnv, "supergraph-config.yml.njk");
  if (template) {
    const subgraphList: Array<{ name: string; url: string }> = [];
    for (const [svcName, svcDef] of Object.entries(servicesConfig)) {
      if (!isDict(svcDef)) {
        continue;
      }
      if (!_GRAPHQL_TYPES.has(svcDef["type"] ?? "")) {
        continue;
      }
      const graphqlPath = svcDef["graphql_path"] ?? "/graphql";
      let url: string;
      if (localServices.includes(svcName)) {
        const internalPort = svcDef["internal_port"] ?? 3000;
        url = `http://${svcName}:${internalPort}${graphqlPath}`;
      } else {
        const k8sPort = k8sPortForService(svcName, servicesConfig, portsConfig);
        if (!k8sPort) {
          continue;
        }
        url = `http://k8s-forwards:${k8sPort}${graphqlPath}`;
      }
      subgraphList.push({ name: svcName.replace(/-/g, "_"), url });
    }
    const rendered = template.render(
      jinjaContext({
        feature_name: feature,
        subgraphs: subgraphList,
      }),
    );
    fs.writeFileSync(outPath, rendered);
    success(`Generated supergraph config (template): ${outPath}`);
    return outPath;
  }
  warn(
    "Template 'supergraph-config.yml.njk' not found -- " +
      "falling back to built-in supergraph config generation",
  );

  // ---- Programmatic generation -----------------------------------------
  const subgraphs: Record<string, unknown> = {};

  for (const [svcName, svcDef] of Object.entries(servicesConfig)) {
    if (!isDict(svcDef)) {
      continue;
    }
    const svcType = svcDef["type"] ?? "";
    if (!_GRAPHQL_TYPES.has(svcType)) {
      continue;
    }

    const graphqlPath = svcDef["graphql_path"] ?? "/graphql";
    let url: string;
    if (localServices.includes(svcName)) {
      const internalPort = svcDef["internal_port"] ?? 3000;
      url = `http://${svcName}:${internalPort}${graphqlPath}`;
    } else {
      const k8sPort = k8sPortForService(svcName, servicesConfig, portsConfig);
      if (k8sPort) {
        url = `http://k8s-forwards:${k8sPort}${graphqlPath}`;
      } else {
        continue;
      }
    }

    const subgraphName = svcName.replace(/-/g, "_");
    subgraphs[subgraphName] = {
      routing_url: url,
      schema: { subgraph_url: url },
    };
  }

  const supergraph = { subgraphs };

  const header =
    "# AUTO-GENERATED FILE — DO NOT EDIT BY HAND.\n" +
    "# Source:    ~/.werkmeister/services.yaml (type: graphql-subgraph,\n" +
    "#            k8s_forward_port)\n" +
    "#            + .werkmeister/workspace.yml (feature local_services)\n" +
    "# Generator: packages/werkmeister-core/src/generate.ts :: generateSupergraphConfig\n" +
    "# Regen:     werkmeister feature up  (or `werkmeister workspace init`)\n" +
    "# To add a subgraph: set its `type: graphql-subgraph` in services.yaml and rerun.\n" +
    "# To change endpoint path, set `graphql_path: /<path>` on the service (default /graphql).\n" +
    `#\n# Feature: ${feature}\n` +
    "# Local subgraphs use the per-feature container network; remote\n" +
    "# subgraphs fall through to the shared k8s-forwards container.\n";
  fs.writeFileSync(
    outPath,
    header + YAML.stringify(supergraph, { indentSeq: false, singleQuote: true }),
  );

  success(`Generated supergraph config (built-in): ${outPath}`);
  return outPath;
}

// ---------------------------------------------------------------------------
// Caddyfile generation
// ---------------------------------------------------------------------------

/**
 * Generate `proxy/Caddyfile` from all active features.
 *
 * The entire generation is protected by the `caddyfile` advisory lock
 * so that concurrent `werkmeister feature up` / `werkmeister feature down` calls cannot
 * produce a Caddyfile that is missing another feature's routes.
 *
 * Parameters
 * ----------
 * allFeatures
 *     Mapping of feature name -> slot info.  If `null` (recommended),
 *     the current slots are re-read from disk inside the lock to ensure
 *     the latest state is used.
 * config
 *     Merged config dict.
 *
 * Returns the path to the generated Caddyfile. Throws `ROUTES_UNREAD`, with nothing
 * written, when it has to read the features and Docker gives no answer.
 */
export async function generateCaddyfile(
  allFeatures: Record<string, SlotEntry> | null = null,
  config: RegistryConfig | null = null,
): Promise<string> {
  const [servicesConfig, portsConfig] = resolveServicesAndPorts(config);
  const proxyDir = path.join(stateInfraRoot(), "proxy");
  fs.mkdirSync(proxyDir, { recursive: true });
  const outPath = path.join(proxyDir, "Caddyfile");
  // Docker creates a directory for a missing bind source; recover from one.
  if (fs.existsSync(outPath) && fs.statSync(outPath).isDirectory()) {
    fs.rmSync(outPath, { recursive: true, force: true });
  }

  // Acquire lock BEFORE reading slots / writing the Caddyfile.  Re-read
  // slots inside the lock so we always see the latest committed state.
  return sandboxLock("caddyfile", async () => {
    if (allFeatures === null || allFeatures === undefined) {
      allFeatures = await getAllSlotsFromDocker();
      // No answer is not "no features": writing that would drop every workspace's routes (SW-1712).
      if (allFeatures === null) {
        throw new SandboxError(
          "Docker isn't answering, so the proxy routes were not refreshed and stay as they were. " +
            "Once it answers, run `werkmeister infra proxy-reload`",
          "ROUTES_UNREAD",
        );
      }
    }

    // Write features.json for the feature selector UI. shared-infra.yml
    // file-binds it to /srv/features.json, outside the shipped :ro ui dir.
    const featuresJson = Object.entries(allFeatures)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .filter(([, featInfo]) => isDict(featInfo))
      .map(([name, featInfo]) => ({
        name,
        slot: featInfo["slot"] ?? null,
        services: featInfo["services"] ?? [],
      }));
    fs.writeFileSync(
      path.join(proxyDir, "features.json"),
      JSON.stringify(featuresJson, null, 2) + "\n",
    );

    return generateCaddyfileLocked(
      allFeatures,
      servicesConfig,
      portsConfig,
      sandboxRoot(),
      outPath,
    );
  });
}

/**
 * Run *write*, a {@link generateCaddyfile} call, for a command with other work to finish: when Docker
 * gave no answer it warns and returns false. Any other error is thrown.
 */
export async function routesWritten(write: () => Promise<unknown>): Promise<boolean> {
  try {
    await write();
    return true;
  } catch (e) {
    if (!(e instanceof SandboxError && e.code === "ROUTES_UNREAD")) throw e;
    warn(e.message);
    return false;
  }
}

/**
 * RE2 pattern matching exactly this feature's `X-Feature` cookie.
 *
 * Caddy has no cookie matcher, so this runs against the whole `Cookie` header.
 * The boundaries are load-bearing: a bare `X-Feature=web` substring would also
 * match `X-Feature=web-v2` and (via the name) `MY-X-Feature=web`, silently
 * routing one workspace's traffic to another's containers.
 */
function featureCookieRegexp(name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `(?:^|;\\s*)X-Feature=${escaped}(?:\\s*;|\\s*$)`;
}

/** One Caddy site block; snake_case keys because the Caddyfile template reads them. */
interface HostRouter {
  hostname: string;
  /** Argument of the site's `tls` directive: the mounted certificate pair, or `internal`. */
  tls: string;
  service: string;
  upstream: string;
  features?: { name: string; upstream: string; matcher: string; cookie_regexp: string }[];
  /** Local-only host: the feature `upstream` belongs to, served only when nothing is selected. */
  fallback?: string;
}

/**
 * The certificate `machine setup` made, or null when Caddy couldn't serve it. Caddy
 * refuses its whole config over one pair it can't load, which takes every route down (SW-1643).
 */
function setupCertificate(): X509Certificate | null {
  const dir = loadIngress().certs_dir;
  try {
    const cert = new X509Certificate(fs.readFileSync(path.join(dir, "localhost.crt")));
    const key = createPrivateKey(fs.readFileSync(path.join(dir, "localhost.key")));
    return cert.checkPrivateKey(key) && Date.parse(cert.validTo) > Date.now() ? cert : null;
  } catch {
    return null;
  }
}

/**
 * Build the Caddy host routers.
 *
 * A routed service may expose up to two site blocks, each terminating a
 * hostname and reverse-proxying to an `upstream` (`host:port`) after copying
 * any `X-Feature` cookie into an `X-Feature` header:
 *
 *  - Remote (K8s): `remote_hostname` -> `remote_upstream` (a cluster Service).
 *    Static — always emitted, independent of workspace slots/features. The cookie
 *    is only copied to a header here; the upstream is fixed.
 *  - Local (docker feature): `hostname` -> one candidate upstream per feature
 *    that declares this service, at `host.docker.internal:<base_port(slot) +
 *    port_offset>`. The `X-Feature` request header, else the `X-Feature` cookie
 *    VALUE, selects which one serves the request, so any number of workspaces
 *    share the hostname concurrently.
 *    A request with neither — or one naming a feature that doesn't run this
 *    service — falls through to `upstream`, the remote tunnel when there is one.
 *    A local-only host has no tunnel (SW-704): a request selecting nothing gets
 *    the first feature by name (`fallback`), marked by an X-Werkmeister-Served-By
 *    response header, and one whose selection matches nothing gets a 404.
 *
 * Selecting on the cookie rather than picking a single winner is what makes
 * concurrent workstreams work. It also stops a torn-down-but-still-registered
 * feature from hijacking the hostname: a feature only ever claims its own cookie
 * value, and the no-cookie default prefers the always-live remote face.
 *
 * Returns `[{hostname, service, upstream, features?}, ...]`, where `features` is
 * `[{name, upstream, matcher, cookie_regexp}, ...]`, omitted entirely when no
 * feature declares the service so the template renders the static form, and
 * `fallback` is set only on a local-only host.
 */
function buildHostRouters(
  allFeatures: Record<string, SlotEntry>,
  servicesConfig: ServicesConfig,
): HostRouter[] {
  const routers: HostRouter[] = [];
  const cert = setupCertificate();
  // shared-infra.yml mounts `ingress.certs_dir` at /etc/caddy/certs.
  const tlsFor = (host: string) =>
    cert?.checkHost(host)
      ? "/etc/caddy/certs/localhost.crt /etc/caddy/certs/localhost.key"
      : "internal";
  for (const [svcName, rc] of Object.entries(loadFeatureRouters(servicesConfig))) {
    // Remote (K8s) face: static upstream, independent of running features.
    if (rc.remoteHostname && rc.remoteUpstream) {
      routers.push({
        hostname: rc.remoteHostname,
        tls: tlsFor(rc.remoteHostname),
        service: svcName,
        upstream: rc.remoteUpstream,
      });
    }
    // Local face: the running docker feature's container, else fall back to the
    // remote upstream so the local host always resolves to a live service.
    if (!rc.hostname) {
      continue;
    }
    const svcDef = servicesConfig[svcName] ?? {};
    const portOffset = isDict(svcDef) ? (svcDef["port_offset"] ?? 0) : 0;
    const candidates = Object.entries(allFeatures)
      .filter(
        ([, fi]) =>
          isDict(fi) &&
          fi["slot"] !== null &&
          fi["slot"] !== undefined &&
          (fi["services"] ?? []).includes(svcName),
      )
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, fi], idx) => ({
        name,
        upstream: `host.docker.internal:${getPortRange(fi["slot"])[0] + portOffset}`,
        // Index-prefixed so two feature names that differ only in characters the
        // sanitiser collapses (`a-b` vs `a_b`) can't produce one matcher name.
        matcher: `feat${idx}_${name.replace(/[^A-Za-z0-9_]/g, "_")}`,
        cookie_regexp: featureCookieRegexp(name),
      }));
    // Prefer the remote tunnel as the no-cookie default: it is always live, and
    // picking a local feature here is what used to let a dead workspace own the
    // hostname. Local-only services have no remote face, so they still fall back
    // to a feature rather than losing the site block entirely, named in `fallback`.
    const fallback = rc.remoteUpstream ? undefined : candidates[0];
    const defaultUpstream = rc.remoteUpstream ?? fallback?.upstream;
    // No feature and no fallback -> nothing to proxy to, skip.
    if (!defaultUpstream) {
      continue;
    }
    routers.push({
      hostname: rc.hostname,
      tls: tlsFor(rc.hostname),
      service: svcName,
      upstream: defaultUpstream,
      ...(candidates.length ? { features: candidates } : {}),
      ...(fallback ? { fallback: fallback.name } : {}),
    });
  }
  return routers;
}

/** Local-only default (SW-704): nothing selected -> the marked fallback; a selection matching nothing -> 404. Mirrors Caddyfile.njk. */
function fallbackLines(feature: string, upstream: string): string[] {
  return [
    "    @no_selection {",
    "        not header X-Feature *",
    "        not header_regexp Cookie (?:^|;\\s*)X-Feature=",
    "    }",
    "    handle @no_selection {",
    `        header X-Werkmeister-Served-By "${feature} (fallback: no feature selected)"`,
    `        reverse_proxy ${upstream}`,
    "    }",
    "    handle /* {",
    '        respond "No running feature named in X-Feature serves {host}; pick one at /__werkmeister" 404',
    "    }",
  ];
}

/** Render host-router site blocks (built-in fallback path). */
function hostRouterLines(routers: HostRouter[]): string[] {
  const lines: string[] = [];
  for (const r of routers) {
    lines.push(`# ${r["service"]} — Caddy terminates ${r["hostname"]} directly`);
    lines.push(`${r["hostname"]} {`);
    lines.push(`    tls ${r["tls"]}`);
    lines.push("");
    lines.push("    # Feature selector UI (sets/clears the X-Feature cookie).");
    lines.push("    @selector_features path /__werkmeister/features.json");
    lines.push("    handle @selector_features {");
    lines.push("        root * /srv");
    lines.push("        rewrite * /features.json");
    lines.push("        file_server");
    lines.push("    }");
    lines.push("    @selector path /__werkmeister*");
    lines.push("    handle @selector {");
    lines.push("        root * /werkmeister/proxy/ui");
    lines.push("        rewrite * /index.html");
    lines.push("        file_server");
    lines.push("    }");
    lines.push("");
    const features = r["features"] ?? [];
    if (features.length) {
      // Header handles first: a per-request header beats the browser-wide cookie (SW-616).
      for (const f of features) {
        lines.push(`    @${f["matcher"]}_header header X-Feature ${f["name"]}`);
        lines.push(`    handle @${f["matcher"]}_header {`);
        lines.push(`        header X-Werkmeister-Served-By ${f["name"]}`);
        lines.push(`        reverse_proxy ${f["upstream"]}`);
        lines.push("    }");
      }
      // One handle per feature, chosen by cookie value -> concurrent workspaces.
      for (const f of features) {
        lines.push(`    # X-Feature=${f["name"]} -> that workspace's containers.`);
        lines.push(`    @${f["matcher"]} header_regexp Cookie ${f["cookie_regexp"]}`);
        lines.push(`    handle @${f["matcher"]} {`);
        lines.push(`        header X-Werkmeister-Served-By ${f["name"]}`);
        lines.push(`        reverse_proxy ${f["upstream"]} {`);
        lines.push(`            header_up X-Feature ${f["name"]}`);
        lines.push("        }");
        lines.push("    }");
      }
      lines.push("    # No cookie, or one naming a feature not serving this service.");
    } else {
      lines.push("    # X-Feature cookie -> X-Feature header (when present), then proxy.");
      lines.push("    @xf header_regexp xf Cookie X-Feature=([^;]+)");
      lines.push("    handle @xf {");
      lines.push(`        reverse_proxy ${r["upstream"]} {`);
      lines.push("            header_up X-Feature {re.xf.1}");
      lines.push("        }");
      lines.push("    }");
    }
    // `/*` rather than a bare `handle`: the more specific selector sibling
    // still wins, and the structural lint's bare-vs-scoped route-drop guard stays
    // meaningful instead of firing on every generated file.
    if (r["fallback"]) {
      lines.push(...fallbackLines(r["fallback"], r["upstream"]));
    } else {
      lines.push("    handle /* {");
      lines.push(`        reverse_proxy ${r["upstream"]}`);
      lines.push("    }");
    }
    lines.push("}");
    lines.push("");
  }
  return lines;
}

/** Inner Caddyfile generator — called while holding the caddyfile lock. */
function generateCaddyfileLocked(
  allFeatures: Record<string, SlotEntry>,
  servicesConfig: ServicesConfig,
  _portsConfig: Record<string, unknown>,
  _root: string,
  outPath: string,
): string {
  const hostRouters = buildHostRouters(allFeatures, servicesConfig);

  // Try template
  const jinjaEnv = getNunjucksEnv();
  const template = getTemplateOrNull(jinjaEnv, "Caddyfile.njk");
  if (template) {
    const rendered = template.render(jinjaContext({ host_routers: hostRouters }));
    fs.writeFileSync(outPath, rendered);
    success(`Generated Caddyfile (template): ${outPath}`);
    return outPath;
  }
  warn("Template 'Caddyfile.njk' not found -- " + "falling back to built-in Caddyfile generation");

  // ---- Programmatic generation -----------------------------------------
  const lines: string[] = [
    "# Auto-generated Caddyfile -- do not edit manually",
    "# Regenerate with: werkmeister infra proxy-reload",
    "",
    "{",
    "    admin localhost:2019",
    "}",
    "",
    ...hostRouterLines(hostRouters),
  ];

  fs.writeFileSync(outPath, lines.join("\n"));
  success(`Generated Caddyfile (built-in): ${outPath}`);
  return outPath;
}

// ---------------------------------------------------------------------------
// Workspace compose orchestration
// ---------------------------------------------------------------------------

/**
 * Allocate a slot and write compose.yml, `.env` and `.werkmeister/werkmeister-context.md`
 * to the workspace root. `workspace init` calls it, and `feature up` when compose.yml is
 * missing or the slot moved.
 *
 * Returns the allocated slot number, or null when no slot was free: compose.yml is
 * then left alone, and the context file is written with its ports pending.
 * With *heldSlot* (`feature up`, which already holds a lease) it allocates nothing
 * and writes for that slot, so it never returns null (SW-1295).
 *
 * Parameters
 * ----------
 * testPath
 *     Path under the feature host that `.werkmeister/werkmeister-context.md`'s
 *     Feature URL should point at (e.g. the route a starting-prompt exercises).
 *     Empty means the host root.
 */
export async function generateWorkspaceCompose(
  feature: string,
  servicesStr: string,
  workspaceRoot: string,
  testPath = "",
  repoNames: string[] = repoDirs(workspaceRoot).map((d) => path.basename(d)),
  generator = "werkmeister workspace init",
  heldSlot?: number,
): Promise<number | null> {
  // Renamed rather than left behind: a stale legacy file beside the new
  // file makes a bare `docker compose` in the workspace warn about two configs.
  migrateWorkspaceCompose(workspaceRoot);
  info(`Generating ${COMPOSE_FILE}...`);
  const servicesConfig = workspaceServices(loadServices(), workspaceRoot);
  const portsConfig = loadPorts();
  const config = { services: servicesConfig, ports: portsConfig };
  const [localServices, unknown] = resolveRequestedServices(servicesConfig, servicesStr);
  if (unknown.length > 0) {
    warn(`Unknown services (skipped): ${unknown.join(", ")}`);
  }

  let slot: number | null = heldSlot ?? null;
  try {
    if (slot === null) slot = await allocateSlot(feature, null, workspaceRoot);
  } catch (exc) {
    const msg = exc instanceof Error ? exc.message : String(exc);
    warn(`Could not allocate slot: ${msg}`);
    // The lock has no distinct timeout error type — it signals one in the message.
    warn(
      msg.startsWith("Timed out")
        ? "Retry `werkmeister feature up`, or remove the stale lock file if no werkmeister process is running."
        : "Run `werkmeister feature down <feature>` on another feature to free a slot, then `werkmeister feature up` here: it writes compose.yml and the ports.",
    );
  }

  if (slot !== null) {
    generateFeatureCompose(feature, slot, localServices, config, workspaceRoot, generator);
    generateFeatureEnv(feature, slot, localServices, config, workspaceRoot);
    generateSupergraphConfig(feature, slot, localServices, config, workspaceRoot);
    const [portStart, portEnd] = getPortRange(slot);
    success(`Compose ready (slot ${slot}, ports ${portStart}-${portEnd})`);
  }

  // Written with no slot too: only the ports need one, and every stage contract reads this file (SW-1155).
  const contextPath = workspaceContextPath(workspaceRoot);
  fs.mkdirSync(path.dirname(contextPath), { recursive: true });
  fs.writeFileSync(
    contextPath,
    renderWorkspaceContext(
      feature,
      slot,
      localServices,
      servicesConfig,
      workspaceRoot,
      testPath,
      repoNames,
    ),
  );
  // Its pre-SW-106 name, so agents reading the old path don't act on stale ports.
  fs.rmSync(path.join(path.dirname(contextPath), "sandbox-context.md"), { force: true }); // name-check: ignore
  success(`Wrote ${path.basename(path.dirname(contextPath))}/werkmeister-context.md`);

  return slot;
}

/**
 * Rewrite `.werkmeister/werkmeister-context.md` when it differs from what
 * {@link generateWorkspaceCompose} would write for *slot* now, or is missing:
 * `feature up` calls it when it does not regenerate compose, so a changed
 * `ingress.local_domain` or registry reaches the file without a re-init (SW-1477).
 * Returns true when it wrote the file.
 */
export function refreshWorkspaceContext(
  feature: string,
  slot: number,
  servicesStr: string,
  workspaceRoot: string,
  testPath = "",
): boolean {
  const servicesConfig = workspaceServices(loadServices(), workspaceRoot);
  const [localServices] = resolveRequestedServices(servicesConfig, servicesStr);
  const content = renderWorkspaceContext(
    feature,
    slot,
    localServices,
    servicesConfig,
    workspaceRoot,
    testPath,
    repoDirs(workspaceRoot).map((d) => path.basename(d)),
  );
  const contextPath = workspaceContextPath(workspaceRoot);
  try {
    if (fs.readFileSync(contextPath, "utf8") === content) return false;
  } catch {
    // Missing: written below.
  }
  fs.mkdirSync(path.dirname(contextPath), { recursive: true });
  fs.writeFileSync(contextPath, content);
  return true;
}

function workspaceContextPath(workspaceRoot: string): string {
  return path.join(dotDir(workspaceRoot), "werkmeister-context.md");
}

/** The context file {@link generateWorkspaceCompose} writes, rendered without writing it. */
function renderWorkspaceContext(
  feature: string,
  slot: number | null,
  localServices: string[],
  servicesConfig: ServicesConfig,
  workspaceRoot: string,
  testPath: string,
  repoNames: string[],
): string {
  const [portStart, portEnd] = slot === null ? [null, null] : getPortRange(slot);
  const reposConfig = loadReposConfig();
  return buildSandboxContextMd(
    feature,
    slot,
    portStart,
    portEnd,
    localServices,
    // SW-872: the mounts compose gives (fragment, dev_links), as the allow rules count them.
    withComposeMounts(
      servicesConfig,
      workspaceRoot,
      workspaceServices(servicesConfig, workspaceRoot),
    ),
    testPath,
    null,
    candidateServiceNames(repoNames, reposConfig, localServices),
    readAutoStop(workspaceRoot),
    tempHomeWrapper(workspaceRoot),
    reposConfig,
    loadCaches(),
    workspaceRoot,
  );
}

/** *servicesStr*'s registry names, then the ones it names that are not in the registry. */
function resolveRequestedServices(
  servicesConfig: ServicesConfig,
  servicesStr: string,
): [string[], string[]] {
  // Build alias map: path basename → canonical service name.
  // Handles a SERVICES entry naming a container/alias that maps to a
  // differently-keyed registry entry.
  const pathAliases: Record<string, string> = {};
  for (const [svcName, svcDef] of Object.entries(servicesConfig)) {
    if (!isDict(svcDef)) {
      continue;
    }
    const stripped = ((svcDef["path"] ?? "") as string).replace(/\/+$/, "");
    const basename = stripped.includes("/")
      ? stripped.slice(stripped.lastIndexOf("/") + 1)
      : stripped;
    if (basename !== svcName) {
      pathAliases[basename] = svcName;
    }
  }

  const resolve = (name: string): string | null => {
    if (name in servicesConfig) {
      return name;
    }
    const resolved = pathAliases[name];
    if (resolved) {
      info(`  Resolved service alias: ${name} → ${resolved}`);
      return resolved;
    }
    return resolved ?? null;
  };

  const requested = servicesStr
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s);
  const resolvedMap = new Map<string, string | null>();
  for (const s of requested) {
    resolvedMap.set(s, resolve(s));
  }
  const localServices = [...resolvedMap.values()].filter((r): r is string => r !== null);
  const unknown = [...resolvedMap.entries()].filter(([, r]) => r === null).map(([s]) => s);
  return [localServices, unknown];
}
