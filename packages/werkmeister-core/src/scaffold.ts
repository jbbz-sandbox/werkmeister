/**
 * Seed content for the machine-global config files in `~/.werkmeister`.
 *
 * These files used to be committed under `<repo>/infra/config/`. They describe
 * the developer's machine — which services exist, which ports they get, what
 * models cost — not the checkout, so they now live in `~/.werkmeister` and this
 * module is the only place their initial content is defined. `werkmeister machine setup`
 * writes each one exactly once: seeding NEVER overwrites an existing file, so
 * a re-run can't clobber hand edits.
 *
 * The seeded files are literal YAML text because their comments ARE the
 * documentation. services.yaml is the exception: it is GENERATED from each
 * repo's .werkmeister/services.yaml fragment by registry_sync.ts, and only its
 * defaults (REGISTRY_DEFAULTS, below) live here, as data.
 */

import * as fs from "node:fs";
import * as path from "node:path";

/** One seeded file and what happened to it. */
export interface SeedResult {
  path: string;
  /** "created" — written now; "present" — already existed, left alone. */
  status: "created" | "present";
}

// ---------------------------------------------------------------------------
// ports.yaml
// ---------------------------------------------------------------------------

export const DEFAULT_PORTS_YAML = `# Port Allocation Scheme
# Each feature slot (1-12) gets a dedicated port range.
#
# k8s port-forward listen-ports (the 9000-range) are NOT defined here — they
# live per-service in services.yaml as \`k8s_forward_port:\` (single source of
# truth for the forward table).

feature_slots:
  count: 12
  base_port: 11100
  ports_per_slot: 20
  # Slot 1: 11100-11119
  # Slot 2: 11200-11219
  # ...
  # Slot 12: 12200-12219
`;

// ---------------------------------------------------------------------------
// model-pricing.yaml
// ---------------------------------------------------------------------------

export const DEFAULT_MODEL_PRICING_YAML = `# Per-million-token USD rates for estimating Claude Code usage cost.
# Empty on purpose: werkmeister's built-in rates price every known model, and
# they change with published pricing. A row here overrides the built-in rate for
# that model and is never rewritten, so it keeps its value after a price change:
# add a row only for a model werkmeister does not know or a rate you must pin.
# Unknown models show token counts with no dollar estimate and a warning.
models:
  # Example only (uncomment to override one model):
  # claude-opus-5-5: { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.20 }
`;

// ---------------------------------------------------------------------------
// secrets.env
// ---------------------------------------------------------------------------

/**
 * Render the starter secrets.env template.
 *
 * Empty by default: a service opts into a required secret by listing it in
 * its own `secrets:` entry in services.yaml, and `werkmeister feature up` only fails fast
 * on the keys the feature's own services declare (secrets.ts
 * `resolveSecrets`). Add real values here as your services need them.
 */
export function renderSecretsEnv(): string {
  return (
    [
      "# Machine-global secrets — real values, never committed.",
      "#",
      "# A service declares the keys it needs via `secrets:` in its services.yaml",
      "# entry; `werkmeister feature up` writes them, as plain KEY, into that service's own",
      "# <workspace>/.env.<service>, and fails fast when one is missing or empty.",
      "#",
      "# Namespace a key by service as <SERVICE>__KEY (service name uppercased,",
      "# - -> _), e.g. MOBILE__EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=... It wins over a",
      "# plain KEY=... line, which stays a shared fallback. Namespaced keys a",
      "# service doesn't declare (e.g. test logins for agents) reach no container.",
      "",
    ].join("\n") + "\n"
  );
}

// ---------------------------------------------------------------------------
// services.local.yaml
// ---------------------------------------------------------------------------

/**
 * The per-machine registry overlay. `werkmeister registry sync` merges it LAST over
 * the generated ~/.werkmeister/services.yaml, so this is where hand edits live now;
 * the generated file itself is never edited.
 */
export function renderServicesLocalYaml(k8sContext: string): string {
  return `# Machine-local registry overrides — hand-edit freely.
#
# \`werkmeister registry sync\` (and \`werkmeister machine setup\`) regenerate ~/.werkmeister/services.yaml
# from every <repo>/.werkmeister/services.yaml under paths.repos_root, then merge
# this file over the result: maps merge, scalars and lists replace. A key here
# beats every fragment, e.g.
#
#   services:
#     frontend:
#       memory_limit: 2G
#
# Leave a repo's fragment out of the registry on this machine (its services,
# setup_services and infrastructure). \`werkmeister machine setup\` asks and writes
# this list; delete the name to re-enable:
#
#   disabled_fragments: [demo-services]
#
# Kube context for a dev cluster — consumed by \`werkmeister infra intercept\`.
k8s_context: ${k8sContext.trim() || "orbstack"}
`;
}

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

/**
 * Write *content* to *target* only when it does not already exist.
 *
 * The never-overwrite rule is what makes `werkmeister machine setup` safe to re-run: the
 * registry files accumulate hand edits, and a setup pass must converge the
 * machine without touching them.
 */
export function seedFile(target: string, content: string, mode = 0o644): SeedResult {
  if (fs.existsSync(target)) {
    return { path: target, status: "present" };
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, { mode });
  // writeFileSync's mode applies only to a file it creates; chmod separately so
  // a pre-existing-but-empty path still lands on the intended permissions.
  fs.chmodSync(target, mode);
  return { path: target, status: "created" };
}

/** The README `machine setup` seeds into the default standards tree (SW-640). */
export const STANDARDS_README = `# Coding standards

werkmeister reads this folder's standard modules into each workspace. Each
workspace gets a routing table, the \`w9r-*-standard\` skills and the
\`_shared/standards.md\` rows. \`werkmeister standards check\` validates the folder.

A module is \`<domain>.md\` or \`<domain>/STANDARD.md\`, with frontmatter:

    ---
    domain: testing
    applies_to: ["**/*.test.ts"]
    phase: [implement, review]
    summary: One line on what the module covers.
    ---

To share one tree across a team, clone it and set \`overrides.standards_dir\`
to its path in \`~/.werkmeister/config.yaml\`. \`machine setup\` writes this
file only when it is missing and never overwrites it.
`;

// ---------------------------------------------------------------------------
// Registry defaults (werkmeister-owned; merged under every repo's fragment)
// ---------------------------------------------------------------------------

/**
 * The `archetypes:` and `mcp_servers:` registries. Owned by werkmeister, not
 * by any app repo: `standards:` keys must match a docs/standards/<key>.md
 * module and the MCP bodies are projected verbatim into .mcp.json, so a
 * fragment references these by name and never redefines them. It may add
 * archetypes of its own (SW-1168), never MCP servers.
 *
 * `${VAR:-}` strings are expanded by the MCP client at session start, not by
 * the registry merge — they are deliberately plain strings here.
 */
export const REGISTRY_DEFAULTS: Record<string, any> = {
  archetypes: {
    "node-web": {
      standards: ["ui", "config", "testing", "typescript"],
      mcp_servers: ["context7"],
      test: "npm test",
    },
    "react-19": {
      standards: ["ui", "config", "testing", "typescript", "react-19"],
      mcp_servers: ["context7"],
      test: "npm test",
      skills: ["vercel-react-best-practices"],
    },
    "node-service": {
      standards: ["service", "testing", "security", "typescript", "migrations"],
      test: "npm test",
    },
    "node-tool": {
      standards: ["engineering", "testing", "security", "typescript", "cli"],
      validate: "Library: run the unit/smoke tests. No URL, cookie, or Caddy step applies.",
    },
    // No mcp_servers (SW-115): .mcp.json is shared with host sessions, where the
    // werkmeister entry's host.docker.internal never resolves. A container opts in
    // with an archetype of its own (`mcp_servers`, docs/configuration.md).
    "mcp-client": {
      standards: ["engineering", "testing", "security", "typescript"],
      validate:
        "Build, then npm run test:integration (Extension Development Host via @vscode/test-cli). " +
        "Walk the open items in MANUAL-CHECKLIST.md for anything visual.",
    },
  },
  // SW-69: a fragment may add caches; it may not redefine these.
  // Volumes, not host dirs: over the VM's file share a warm pnpm install took
  // 15.5 s against 5.6 s from a volume (SW-31).
  caches: {
    // No prune rule: node_modules is a per-feature volume, so pnpm copies from
    // the store and every store file has one link; `pnpm store prune` would empty it.
    "pnpm-store": {
      path: "/pnpm-store",
      env: { npm_config_store_dir: "/pnpm-store" },
      detect: ["pnpm-lock.yaml"],
    },
    // SW-35: without TURBO_CACHE_DIR a worktree's builds land in its main
    // checkout's .turbo, unbounded; turbo itself evicts past the max age on each run.
    turbo: {
      path: "/turbo-cache",
      env: { TURBO_CACHE_DIR: "/turbo-cache", TURBO_CACHE_MAX_AGE: "14d" },
      detect: ["turbo.json"],
      max_age: "14d",
    },
  },
  mcp_servers: {
    context7: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@upstash/context7-mcp"],
      env: { CONTEXT7_API_KEY: "${CONTEXT7_API_KEY:-}" },
    },
    // In no built-in archetype: a repo opts in with one of its own (SW-1432). Isolated profile, no
    // file: pages, nothing sent to Google. Init fills in the browser from the machine's config.
    "chrome-devtools-react": {
      type: "stdio",
      command: "npx",
      args: [
        "-y",
        "chrome-devtools-mcp@^1.17.0",
        "--categoryExperimentalThirdParty=true",
        "--isolated",
        "--no-usage-statistics",
        "--no-performance-crux",
        "--fileNavigations=false",
        "${WERKMEISTER_BROWSER_ARG}",
      ],
    },
    werkmeister: {
      type: "http",
      // The workspace token (.werkmeister/token) names the workspace; no feature header (SW-184).
      url: "http://host.docker.internal:${WERKMEISTER_MCP_PORT:-3002}/mcp",
      headers: { Authorization: "Bearer ${WERKMEISTER_MCP_TOKEN}" },
    },
  },
};
