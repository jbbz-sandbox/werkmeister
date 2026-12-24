# Resource and container management

How Werkmeister runs many features at once: what a feature and a workspace are, and how slots, the proxy and the baseline fit together. Each ticket gets its own workspace, git worktree, containers and routing, side by side without collisions. To get going first, see the [Quick Start](quick-start.md). For memory and CPU tuning, see [Docker resources](docker-resource-optimization.md).

## Overview

Werkmeister is a CLI that runs many features at once on one machine. Each feature runs only the services with code changes, locally in Docker containers. Everything else comes from a baseline: a k8s cluster through containerized `kubectl port-forward` processes, a remote host, or nothing ([Without Kubernetes](topology.md#without-kubernetes)).

A Caddy reverse proxy terminates HTTPS, serves the feature selector UI, and routes each service's public hostname directly. It reads an `X-Feature` cookie or header from incoming requests and routes them to that feature's local containers, or to the baseline for services that aren't running locally.

What that gets you:

- Low memory: a local service costs about half a gigabyte, so a feature running two or three of them uses a fraction of what the full stack would.
- Isolation: each feature gets its own Docker network, port range, and compose stack, so features can't step on each other.
- Auto-detection: `werkmeister feature up` looks at your git changes to work out which services to run.
- Many features at once: a feature costs only the services it runs locally, so how many fit depends on the memory you give the container manager. The default is 12 slots (`feature_slots.count`), and you can raise it.

## Cluster Access

The k8s port-forwards need a working kubectl context. Werkmeister's default is the
local OrbStack cluster, named by the top-level `k8s_context` key in
`~/.werkmeister/services.yaml` (e.g. `k8s_context: orbstack`).

```bash
kubectl config get-contexts        # list available contexts
kubectl config current-context     # confirm the active one
kubectl get nodes                  # confirm the cluster answers
```

Authentication is whatever your kubeconfig already carries. OrbStack embeds a
client cert, so no cloud-provider CLI or auth plugin is required. If you point
`k8s_context` at a remote cluster, set that context up with your provider's own
tooling first; Werkmeister only reads the resulting kubeconfig.

## Workspace Directory

Werkmeister supports two workspace layouts:

The **standalone layout** (the default) checks repos out flat in `~/workspace/`:

```
~/workspace/
└── werkmeister/        # standard git clone
```

Feature names are arbitrary labels (not directory names). Override the default path with `--workspace` or `paths.workspaces_root` in `~/.werkmeister/config.yaml`.

The **multi-feature layout** nests one workspace per feature: one parent dir, one subdir per feature. To use it, set `paths.workspaces_root`. A workspace created by `werkmeister workspace new` keeps each repo's git worktree in a `code/` folder:

```mermaid
flowchart TD
  root["~/workspace (paths.workspaces_root)"] --> ws["feature-abc/"]
  root --> other["feature-xyz/ ..."]
  ws --> meta[".werkmeister/ (workspace record)"]
  ws --> cw["feature-abc.code-workspace"]
  ws --> code["code/ (ignored by the record branch)"]
  code --> r1["werkmeister/ (git worktree)"]
  code --> r2["other-repo/ (git worktree)"]
```

One `/code/` rule in the workspace's `.gitignore` keeps the worktrees out of the record branch. A workspace created before the `code/` folder keeps its worktrees at `feature-abc/<repo>`: a workspace uses one layout or the other, picked by whether it has a `code/` folder, and werkmeister never moves one.

To see every repo's uncommitted changes at once, open `feature-abc/feature-abc.code-workspace` in VS Code, Cursor or Windsurf. It lists the workspace root and each repo, so Source Control shows one section per repo. The Claude Code desktop Changes pane shows only the repo of the session's folder, so it cannot follow a workspace that spans several repos; use the editor's Source Control view or `git -C code/<repo> status`.

Werkmeister doesn't depend on the layout otherwise: any directory with worktrees under `<workspaces_root>/<feature>/` works.

### The root workspace

`paths.workspaces_root` is also where the root session runs: it routes into workspaces and runs `/next-wave`, `/triage` and `/check-in`. `werkmeister machine setup` and `werkmeister machine migrate` write its `CLAUDE.md`, with the routing table, the on-entry steps, each project in `projects:` (rank order, board, `group_cap`), the wave rules, "Offering choices" and "The one rule". That text sits between `<!-- >>> werkmeister root >>> -->` and `<!-- <<< werkmeister root <<< -->` and is replaced on each run. Everything outside the markers is yours and is never changed: a new file gets a `## This machine` heading below the block for your own rules.

A hand-written `CLAUDE.md` with no markers changes only when you answer yes to setup's "Add the generated block at the top…?" (default no). `--yes`, `--check` and `migrate` leave it as it is. The root's skills come from the werkmeister plugin. A hand copy in `<workspaces_root>/.claude/skills/` of a skill the plugin ships is reported as a `root skills` warning, and never removed.

## Features & Workspaces

A **feature** is a named unit of development work. The feature name is an arbitrary label used for slot allocation, container naming, and proxy routing.

By default, Werkmeister looks for repos in `~/workspace/`. Override with `--workspace` or `paths.workspaces_root` for per-feature workspace nesting.

Werkmeister picks the workspace in this order (see `resolveWorkspace` in `packages/werkmeister-core/src/config.ts`):
1. `--workspace` flag (explicit path)
2. `paths.workspaces_root` in `~/.werkmeister/config.yaml`
3. Auto-detect from the current directory: walk up to the nearest `.git` boundary and use its parent, so you can run `werkmeister` from inside a repo/worktree
4. `~/workspace/` (fallback)

When you run `werkmeister feature up my-feature`, the CLI:
1. Resolves the workspace directory (default: `~/workspace/`, or per the priority above)
2. Reads the `SERVICES=` list from the workspace's `.env` (written by `init-workspace`)
3. Looks each one up in `~/.werkmeister/services.yaml`
4. Starts only those services locally

## Initializing a Workspace

`werkmeister workspace init` writes the per-feature `AGENTS.md` and `.env` into the workspace root. Each input resolves in this order (first non-empty wins):

1. **CLI flag**: `--feature`, `--services`, `--issue-id`, `--test-path`, `--description`, `--task`
2. **`WERKMEISTER_*` env var**: `WERKMEISTER_SERVICES`, `WERKMEISTER_ISSUE_ID`, `WERKMEISTER_TEST_PATH`, `WERKMEISTER_DESCRIPTION`, `WERKMEISTER_TASK`. `WERKMEISTER_FEATURE` is not an input: every workspace container exports it as its own feature name.
3. **Config file**: `<workspace>/.werkmeister/workspace.yml` (override with `--config <path>` or `WERKMEISTER_WORKSPACE_CONFIG`; legacy `workspace.jsonc` / `workspace.json` are still read)
4. **Stdin / defaults**: piped stdin or a slug-derived hint from the workspace directory name (for `task`)

```bash
werkmeister workspace init \
    --feature blog \
    --services frontend,backend \
    --issue-id <ref>
```

`<ref>` is an issue ID in the tracker `werkmeister machine setup` picked; it is stored as `issue_id` in
`.werkmeister/workspace.yml`.

## Slots & Port Ranges

Each active feature is assigned a **slot** (numbered 1 to `feature_slots.count`, default 12). The slot determines the feature's 20-port host range, and a service's host port is that range's base plus its `port_offset` from `~/.werkmeister/services.yaml`. The table and formula are in [Port Allocation](configuration.md#port-allocation).

The slot is recorded as the `com.werkmeister.slot` label on the feature's containers, so it survives terminal restarts.

## k8s Port-Forwards (Baseline)

All services are available from k8s on a fixed port range (9000–9099), shared across all features. They're the baseline: when a feature doesn't run a service locally, its requests go to the k8s forward.

k8s port-forwards run inside a Docker container (`k8s-forwards`) that is part of the shared infrastructure (`apps/cli/infra/compose/shared-infra.yml`). Containers reach them by the Docker DNS name `k8s-forwards` on the `werkmeister-shared` network. The port table is in [k8s Forward Ports](configuration.md#k8s-forward-ports).

These ports are internal to the Docker network: other containers reach them at `k8s-forwards:9xxx`. Start the forwards with `werkmeister infra connect` before you start any feature.

## Caddy Reverse Proxy

Caddy runs as a Docker container (ports 80 and 443) and handles:

1. **HTTPS termination**: on port 443, with locally trusted certificates
2. **Feature selector UI**: a web page at `https://frontend.local.werkmeister.io/__werkmeister` for setting the active feature in your browser
3. **Feature resolution**: Caddy matches the `X-Feature` cookie and reverse-proxies to that feature's local container, falling back to the k8s baseline when the service isn't running locally
4. **Per-service hostnames**: each routed service gets its own hostname derived from `ingress.local_domain` (e.g., `frontend.local.werkmeister.io`)

The base domains default to `local.werkmeister.io` and `remote.werkmeister.io`. `werkmeister machine setup` writes them into `~/.werkmeister/config.yaml`, so a machine set up before the defaults moved off `local.sandbox.com` keeps its domains, certificate and `/etc/hosts` entries. To move one, change the domains in the `werkmeister machine setup` wizard; it regenerates the certificate and hosts entries for them. <!-- name-check: ignore -->

The Caddyfile is regenerated automatically whenever you run `werkmeister feature up`, `werkmeister feature down`, `werkmeister feature drop`, or `werkmeister infra proxy-reload`.

## Which services run locally

`werkmeister feature up` runs the services listed in the workspace's `.werkmeister/workspace.yml` `services:` key (or passed with `-s`). Everything else is reached in the cluster through the k8s-forwards tunnels.

## Concurrency & Isolation

Each feature runs in an isolated environment:

- **Docker networks**: each feature gets its own bridge network (`werkmeister-<feature>`)
- **Container names**: prefixed with the feature name (`<feature>-<service>`)
- **Named volumes**: `node_modules`, build caches, and other named volumes are prefixed with the feature name (e.g., `my-feature-frontend_node_modules`) so concurrent features never share mutable state
- **Port ranges**: each feature's slot maps to a dedicated host port range (see [Slots & Port Ranges](#slots--port-ranges))
- **Generated files**: each feature's `compose.yml` and `.env` are written to its workspace root, and, when the registry has a GraphQL subgraph, `supergraph-config.yml` to `<workspace>/.werkmeister/`

In single-repo mode (`~/workspace/` with one checkout per repo), all features share one checkout, so two features that change the same repo see each other's uncommitted changes. To run them side by side, use the per-feature layout: set `paths.workspaces_root: <parent>` and put git worktrees under each feature subdir.

## Optional shared infrastructure

Jaeger and RedisInsight are opt-in. To start either or both with the shared infrastructure, add their profiles to `~/.werkmeister/config.yaml` and run `werkmeister infra connect` again:

```yaml
infra:
  profiles: [redisinsight, jaeger]
```

For a one-off, `COMPOSE_PROFILES=redisinsight werkmeister infra connect`. `werkmeister infra down` removes them either way.

No cluster? `infra.baseline` runs the base services you aren't changing from digest-pinned images, and each service's `baseline_upstream` in `services.yaml` points `{service}` references at them. See [Without Kubernetes](topology.md#without-kubernetes).

## Creating a workspace

`werkmeister workspace new`, `--browser-form`, the MCP `workspace` /
`create-workspace` tools and the /workspaces pane all run the same `createWorkspace`.
With an issue ID it fetches the issue (failing if it can't), stores it in
`.werkmeister/issue.md`, fills the task from the title, and rewrites the issue into a
description and starting prompt for any you left empty (`--no-distill` to skip).
Both context strategies show the issue in AGENTS.md and the brief.

The copy is frozen at creation. To update it: `werkmeister workspace init --refresh-issue`
(it leaves the brief alone unless the brief is still the untouched placeholder, which it rebuilds from the issue). `werkmeister infra connect` reports whether this machine can read
the issue tracker and, on a terminal, offers `gh auth login`.

## Caddy Proxy & Feature Selector UI

### Proxy Setup

The Caddy proxy runs as part of shared infrastructure (`apps/cli/infra/compose/shared-infra.yml`):

```bash
# Start (included in werkmeister infra connect)
docker compose -f apps/cli/infra/compose/shared-infra.yml up -d caddy

# Stop
docker compose -f apps/cli/infra/compose/shared-infra.yml stop caddy

# View logs
docker compose -f apps/cli/infra/compose/shared-infra.yml logs -f caddy
```

Container details:
- Image: `caddy:2-alpine`
- Name: `w9r-caddy`
- Ports: 80 (HTTP), 443 (HTTPS)
- Volumes: Caddyfile (read-only), UI files, Caddy data/config
- Health check: `caddy validate --config /etc/caddy/Caddyfile`

### Feature Selector UI

Visit `https://frontend.local.werkmeister.io/__werkmeister` in your browser to:
- See the currently active feature (from the `X-Feature` cookie)
- Switch to a different feature by typing the name and clicking "Set Feature"
- Clear the feature cookie to return to the k8s baseline

The UI sets a cookie named `X-Feature` with a 30-day expiry. Caddy reads this cookie to determine routing.

### Manual Feature Switching

Without the UI, you can set the feature via:

**Cookie (browser):**
```javascript
document.cookie = "X-Feature=my-feature; path=/; max-age=2592000";
```

**Header (curl/API tools):**
```bash
curl -H "X-Feature: my-feature" https://frontend.local.werkmeister.io/
```

**Browser extension:** Use a header-injection extension like ModHeader to add `X-Feature: my-feature` to all requests.

## k8s Port-Forwards (Containerized)

k8s port-forwards run inside a Docker container. It is part of the shared infrastructure and is managed through `apps/cli/infra/compose/shared-infra.yml`.

### Container Details

- **Container name**: `w9r-k8s-forwards`
- **Built from**: `apps/cli/infra/compose/k8s-port-forward/Dockerfile`
- **Network**: `werkmeister-shared` (accessible to all feature containers via DNS name `k8s-forwards`)
- **Health checks**: Managed by Docker health checks defined in the compose file

### Common Operations

```bash
# View port-forward logs
docker logs w9r-k8s-forwards

# Follow logs in real-time
docker logs -f w9r-k8s-forwards

# Restart the container (re-establishes all port-forwards)
docker compose -f apps/cli/infra/compose/shared-infra.yml restart k8s-forwards

# Check container health
docker inspect --format='{{.State.Health.Status}}' w9r-k8s-forwards
```

### How It Works

The container runs a single entrypoint script that starts all `kubectl port-forward` processes internally. If a port-forward process dies, the script restarts it. Docker health checks verify that all expected ports are listening inside the container.

## Cleanup & Disk Usage

Running multiple features concurrently creates per-feature Docker volumes for `node_modules` and build caches. They stay after `werkmeister feature down` so the next `werkmeister feature up` starts faster.

To clean up one feature:
```bash
# Stop a feature and keep volumes (faster next startup)
werkmeister feature down my-feature

# Stop a feature and remove its volumes
werkmeister feature down my-feature --volumes
```

To clean up in bulk:
```bash
# See what's orphaned (safe — no changes)
werkmeister machine clean --dry-run

# Remove orphaned volumes and generated files from stopped features
werkmeister machine clean

# Nuclear option: tear down everything
werkmeister machine clean --all
```

To inspect volumes by hand:
```bash
# List all Werkmeister-related Docker volumes
docker volume ls | grep -E '^\S+-(backend|frontend)'

# Remove a specific volume
docker volume rm my-feature-frontend_node_modules
```

Each feature's volumes are named `<feature>-<volume_name>` (e.g., `my-feature-frontend_node_modules`), so concurrent features never share mutable Docker state.
