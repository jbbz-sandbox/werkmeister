# Configuration

Reference for the registry, ports, config files, generated files, environment variables and paths.

## Services Reference

### Application Services

The registry is `~/.werkmeister/services.yaml`, and it is **generated**: `werkmeister machine setup`
(or `werkmeister registry sync`) merges every `<repo>/.werkmeister/services.yaml` found
under `paths.repos_root`, then applies `~/.werkmeister/services.local.yaml` on top.
Edit a repo's fragment or the local file, never the generated one.
`werkmeister workspace new` and `init-workspace` regenerate it first, so a new workspace
renders the fragments as they are on disk; a hand-written registry is left alone with a warning.
A workspace's `compose.yml` then takes each of its own repos' services from the fragment in that
repo's worktree, merged over the registry, so a branch that changes a service's `command:`, image, setup or
volumes runs that change in its feature containers before merge; other repos' services, and the registry
file, stay as they are. The demo
registry comes from the `demo-services` repo's own fragment (our private example app;
see [Local Kubernetes bootstrap](../README.md#local-kubernetes-bootstrap)):

| Service | Repo | Path in Repo | Type | Internal Port | port_offset | Health Endpoint |
|---|---|---|---|---|---|---|
| backend | demo-services | `apps/backend` | api | 3000 | 0 | /health <!-- docs-check: ignore --> |
| frontend | demo-services | `apps/frontend` | web | 3000 | 1 | / <!-- docs-check: ignore --> |

The columns above are the required keys. `werkmeister feature services` lists whatever is registered.

### Leaving a repo out on this machine

Every checked-out repo with a fragment is on by default. To keep a repo's services and k8s
forwards off this machine without deleting its fragment, untick it when `werkmeister machine setup`
asks which repos this machine develops. Setup keeps the answer under `disabled_fragments` in
`~/.werkmeister/services.local.yaml`; you can also edit the list by hand, then run
`werkmeister registry sync`:

```yaml
disabled_fragments: [demo-services, wellness]
```

Sync leaves out that repo's `services`, `setup_services` and `infrastructure`, along with any
entry in `services.local.yaml` that belongs to it (its `repo:` names it, or it patches one of
its services). It prints a `fragment <repo>` line for each repo it skips, and the generated
file's header lists the skipped fragments as `# Disabled:`. `werkmeister registry sync --check`
counts a disabled repo as expected, not as drift. Port allocation still counts a disabled
repo's ports, so turning it back on never collides.

To turn a repo back on, tick it in `werkmeister machine setup`, or delete its name from the list
and run `werkmeister registry sync`. If it declares k8s forwards, run `werkmeister infra up`
afterwards, which starts their tunnels. Until the repo is on, `werkmeister workspace new` refuses
to create a workspace for it.

Before you turn a repo off, finish or stop its running workspaces: their services leave the
registry, and the next `werkmeister infra up` drops the tunnels they use.

### Fragments

How to write a repo's fragment, and how its `test:` and `validate:` are used, is on [Registry fragments](registry-fragments.md).

### Infrastructure Services

These always come from k8s and never run locally:

| Service | k8s Forward Port | Internal Port | Namespace |
|---|---|---|---|
| Redis | 9050 | 6379 | default |
| PostgreSQL | 9051 | 5432 | default |

Each entry belongs to the repo whose fragment declares it: the generated registry records it as
`repo:`, and turning that repo off leaves the entry out. When no repo that is on declares a k8s
forward, `werkmeister infra up` and `werkmeister infra connect` don't run the `k8s-forwards`
container, and remove one left from before.

### Setup Services

Before a monorepo's application services can start, setup services install its dependencies and build its shared packages:

| Setup Service | Repo | Monorepo Type | Memory Limit | Purpose |
|---|---|---|---|---|
| _(none)_ | — | — | — | The demo registry defines no setup services. Add them under `setup_services:` in `~/.werkmeister/services.yaml` for monorepos that need a shared install/build step before their services start. |

A feature that uses services from a monorepo gets that monorepo's setup services in its generated Docker Compose file.

### Self-hosting the Werkmeister repo

The four workspaces of this repo (`apps/cli`, `apps/werkmeister-dashboard`,
`packages/werkmeister-core`, `packages/werkmeister-vscode`) can be registered as services so a
feature workspace develops Werkmeister itself. `apps/cli` and `apps/werkmeister-mcp` have no
service of their own: `werkmeister-core` is bundled into both, so its container and its
gate row cover them, and a change to core and the CLI runs the suites once. The
registry shape is the one in [Services Reference](#services-reference);
the pieces that are not obvious from the demo services:

- **One `node:22` image everywhere.** `better-sqlite3`, `keytar`, `sharp` and the
  esbuild/rollup/swc binaries ship glibc prebuilds only; alpine will not load them.
- **Library and extension services idle.** Their containers run `sleep infinity`
  under `init: true` with no healthcheck, so they cost almost nothing at rest and stop
  fast; the gate `docker exec`s their tests. `werkmeister feature up --dev` (or
  `WERKMEISTER_DEV=1 docker compose up -d`) runs their `command:` watchers instead. The
  template still publishes a port, so a placeholder `internal_port` keeps their slot.
- **Host access for `werkmeister-core` and `werkmeister-dashboard`.** Those two drive the host:
  they get `/var/run/docker.sock` plus `~/.werkmeister`, `~/repos`, `~/features` and `~/.kube`
  bind-mounted at their *host* paths, `HOME` set to match, and the docker, compose and
  kubectl binaries from the per-feature `tools` volume that
  `apps/cli/infra/compose/scripts/werkmeister-install-startup.sh` fills. The generated compose files carry
  host bind-mount paths and the daemon is the host's, so the paths must be identical on both
  sides.
- **`werkmeister-install` reinstalls only when the lockfile changes.** It skips
  `pnpm install --frozen-lockfile` (`npm ci` on a branch still on `package-lock.json`) while <!-- docs-check: ignore -->
  the lockfile and Node major version match the stamp in the node_modules volume. It also
  mounts `~/repos` with git's `safe.directory`, so turbo hashes inputs the same way the app
  containers do. Installs are queued host-wide through `~/.werkmeister/locks`, at most
  `WERKMEISTER_INSTALL_SLOTS` (default 2) at a time, and builds run one at a time. The PR
  gate's service starts don't re-run it once it has succeeded for the current lockfile and
  Node major: they start the service with `--no-deps`, and the gate's own `turbo run
  test` builds what it tests. `werkmeister feature up`, with or without `--service`, still
  re-runs it, so a service started after a pull gets a fresh build. To force a reinstall, run
  `werkmeister feature down -v`. After upgrading, run `werkmeister registry` so the new
  command reaches `~/.werkmeister/services.yaml`.
- **Shared build and package caches.** The registry's built-in `turbo` and
  `pnpm-store` caches attach to `werkmeister-install` and the four services because the repo has
  `turbo.json` and `pnpm-lock.yaml`. Each is a shared named volume (`werkmeister-turbo` at
  `/turbo-cache`, `werkmeister-pnpm-store` at `/pnpm-store`), so a commit any workspace has built
  restores in about a second everywhere, including in the gate's `turbo run test` (`--force`
  measures a cold run), and each package version downloads once per machine. Volumes, not
  host dirs: reads over the VM's file share made a warm install about three times slower.
  node_modules is a per-feature volume on another filesystem, so pnpm copies files out of
  the store rather than hard-linking them. `werkmeister feature status` shows each cache's size and
  age. `werkmeister cache prune` deletes turbo entries older than 14 days (turbo also does
  that itself at the start of each run); `werkmeister cache prune pnpm-store --reset` empties
  the store, and the next install refills it. Add `--dry-run` to see what would go first.
  The old `~/.sandbox/cache/turbo`, `~/.sandbox/cache/pnpm-store` and <!-- name-check: ignore -->
  `~/repos/sandbox/.turbo/cache` dirs are no longer written; delete them by hand. `pnpm` <!-- name-check: ignore -->
  itself is corepack's shim in the `tools` volume, with the pnpm build it fetches kept there
  too (`COREPACK_HOME`), so the four services can run `pnpm turbo …` without an install of
  their own.
- **`werkmeister` inside the container is the worktree's own build.** `PATH` puts
  `/app/apps/cli` first. `werkmeister_root` in `~/.werkmeister/config.yaml` still points at the main
  checkout, so templates and `apps/cli/infra/` come from there (see the known issue on machine-global
  `werkmeister_root`). **Never run `werkmeister machine config --write` or `werkmeister machine setup` from a worktree**, on the
  host or in the container: it silently repoints the whole machine.
- **The dashboard binds `HOST`.** It defaults to loopback for the reasons in `main.ts`; the
  registry sets `HOST=0.0.0.0` because the container network is the isolation boundary and
  Docker's published port is the only way in.
- **New hostnames need `/etc/hosts` entries.** The wildcard certificate already covers
  `*.local.werkmeister.io`, but `werkmeister-dashboard.local.werkmeister.io` only resolves after
  `werkmeister machine setup` (run from the main checkout) reconciles `/etc/hosts`, which needs sudo.
  `werkmeister feature up` and `werkmeister infra proxy-reload` warn about any routed host that does
  not resolve to 127.0.0.1 and print the `/etc/hosts` line to add.
  Caddy emits its site block only once a running feature declares the service.
- **Inside the container, `werkmeister feature status` shows every k8s forward as dead** and `kubectl`
  cannot reach OrbStack's API server: both probe `127.0.0.1`, which is the container's own
  loopback. The forwards are fine; read their state from the host. `werkmeister feature up`, `down`,
  `status` (for features) and `workspace` all work from inside. This applies to a container
  running the CLI *directly*. A container that calls the host MCP surface (`apps/werkmeister-mcp`)
  instead is unaffected: `status` runs on the host, so the forward health it reports
  is the real one.
- **Not covered:** the `gh` and `claude` binaries. Telepresence needs a daemon that owns the
  host's routing (or, with `--docker-daemon`, the Docker socket and a kubeconfig), so
  `werkmeister infra intercept` and `werkmeister infra connect` must run on the host, either from a host
  terminal or through the `intercept` and `connect` tools on `apps/werkmeister-mcp`,
  which run host-side with exactly the authority a host terminal has.
- **A container can instead hold no daemon at all.** `apps/werkmeister-mcp` is the host daemon
  (port 3002; kept up by launchd on macOS or a systemd user unit on Linux once `werkmeister machine setup`
  installs it, else started by
  `werkmeister infra connect`). It exposes every Werkmeister verb over authenticated HTTP, so a container
  needs only `~/repos`, `~/features` and a token: no docker socket, docker
  CLI, kubectl or `werkmeister` binary. It is the only managed web server that binds
  `0.0.0.0`, via a per-app `env` on its `WebApp` entry; never arrange that by exporting
  `HOST` before `werkmeister infra connect`, which would also expose the unauthenticated dashboard.
  Its `mcp_servers.werkmeister` registry entry is deliberately in no archetype, because `.mcp.json` is
  shared with host sessions, where `host.docker.internal` does not resolve. See
  `apps/werkmeister-mcp/README.md`.
- **Wiring a service to drive Werkmeister that way** takes four edits to
  `~/.werkmeister/services.yaml`, and the granularity is the *service*, not the workspace:
  `services:` entries are machine-global, so a fresh workspace does not isolate a change.
  1. A top-level `x-mcp-client:` block **above** `services:` (YAML resolves anchors in
     document order) holding `mounts: &mcp_client_mounts` (`~/repos` and `~/features` at
     identical host paths) and `env: &mcp_client_env` (`HOME` and the `GIT_CONFIG_*`
     `safe.directory` trio). Loaders read seven top-level keys, so `x-`-prefixed ones are
     ignored. No socket, no `~/.werkmeister`, no `~/.kube`, no tools volume: the host server
     holds all of that.
  2. `extra_volumes: *mcp_client_mounts` and `environment: *mcp_client_env` on the service.
  3. An archetype of its own carrying `mcp_servers: [werkmeister]`, worn only by that service.
     Hand-adding `werkmeister` to a workspace's `.mcp.json` does **not** stick: the projection
     prunes any registry-known server the present archetypes don't want, so the next
     `init-workspace` deletes it.
  4. `secrets: [WERKMEISTER_MCP_TOKEN]` on the service entry, which routes the token through the
     service's own `.env.<service>`. The value comes from `~/.werkmeister/mcp-token`, which the
     daemon writes on its first start; a non-empty one in the workspace's `env_vars:` or in
     `~/.werkmeister/secrets.env` wins. Never put `${WERKMEISTER_MCP_TOKEN}` in the service's `environment:`:
     compose expands it from whichever shell ran it (for the `up` tool, the MCP
     server's own env, where it is unset), and `environment:` beats `env_file:`, so it
     would shadow the real value with an empty string.

  Then `werkmeister workspace init` and `werkmeister feature down <feature> && werkmeister feature up <feature>`. To
  check it, `docker exec` into the container and POST an MCP `initialize` to
  `http://host.docker.internal:3002/mcp` with `Authorization: Bearer $WERKMEISTER_MCP_TOKEN`
  and `Accept: application/json, text/event-stream`, with no `Origin` header (the
  server rejects one with 403). Drive a *different* feature than the container's own: tearing
  down its own feature kills the caller mid-call.

### Running the agent itself in isolation

The four-edits recipe above wires a *compose service* that Werkmeister manages. The
same server also lets you put the whole agent (Claude Code, the editor, your shell)
somewhere isolated from the host, with port 3002 as the only bridge back. Shape 0 is
generated for you; 1–3 are by hand, in order of how much they share with the host.

**What every shape needs.** The server holds the Docker privilege, so the isolated side
needs none of the socket, `kubectl`, `~/.kube`, `~/.werkmeister` or the `werkmeister` binary.
It does need:

- `~/repos` and `~/features` mounted at their **host** paths. A worktree's `.git` is a
  file holding an absolute `gitdir:` pointer into the main checkout's `.git/worktrees/`,
  so a different mount point breaks every git command in the workspace.
- `HOME` matching the host user, and `GIT_CONFIG_COUNT=1`,
  `GIT_CONFIG_KEY_0=safe.directory`, `GIT_CONFIG_VALUE_0=*`, because the mounts arrive owned by
  a different uid.
- The workspace's own token, `.werkmeister/token`, which `init-workspace` writes, sent as
  `Authorization: Bearer <token>`. The token names the workspace, so no feature header is needed: the daemon lists only
  that workspace's verbs (`up`, `status`, `logs`, `stop`, `down`, …) and refuses any other
  workspace with error code `SCOPE`. It is an identity, not a security boundary: with
  `~/repos` and `~/features` mounted read-write, the agent can already change what the
  host runs. Use `~/.werkmeister/mcp-token`, the machine token, only for host-wide tools.
- A route to the host's 3002: `host.docker.internal` resolving to the host gateway.
- A container-only MCP registration for `http://host.docker.internal:3002/mcp` carrying
  that header, made inside the container. Never put it in the
  workspace's `.mcp.json`: host sessions share that file, and `host.docker.internal` does
  not resolve on the host.

Two things stop working on the isolated side, by design. The `werkmeister` plugin's
MCP entry runs `werkmeister internal mcp` over stdio, and its skills shell out to the CLI; with
no binary there, use the tools the HTTP server exposes instead. And the
dashboard on 3001 is loopback-only and unauthenticated, so it is correctly unreachable.

**0. The generated devcontainer.** On a `harness: claude` workspace, `init-workspace` writes
`<workspace>/.devcontainer/devcontainer.json`; any other harness gets none, and a generated
one left from before is removed, since it runs only Claude Code. The file sets every item
above: `~/features` (as the workspace mount) and `~/repos` bound at their host paths, `HOME` and the
`GIT_CONFIG_*` trio in `containerEnv`, `--add-host host.docker.internal:host-gateway` in
`runArgs`, and a `postCreateCommand` that installs `claude` and runs
`claude mcp add-json --scope user werkmeister` for `http://host.docker.internal:3002/mcp`
with a `headersHelper` that reads the mounted `.werkmeister/token` at every connect, so a
re-minted token needs only a reconnect (`/mcp`), not a rebuild. It is regenerated on every
`init-workspace`; don't edit it. Open the workspace folder in VS Code and pick **Reopen in
Container**, or run `npx @devcontainers/cli@latest up --workspace-folder ~/features/<workspace>`
(0.89.0 or later: 0.80.0 hangs after `startEventSeen` on OrbStack).

`~/.claude` inside is one volume, `werkmeister-claude-home`, shared by every workspace's
container, so you log in to `claude` once. Or skip the login: export a `claude setup-token`
token as `CLAUDE_CODE_OAUTH_TOKEN` on the host before the container is created; the
devcontainer reads it at every attach (`remoteEnv`), so no generated file or container holds it
and a new token needs only a reopen.
Each container still reaches only its own workspace: the registration lives in
`~/.claude.json`, outside the volume, is made again on every create, and sends that
workspace's token. Close-out, abandon and `clean` never remove the volume; to reset the
shared login, `docker volume rm werkmeister-claude-home` with no devcontainer running.
The volume holds no plugins,
so only the HTTP server's tools appear. Check it with `claude mcp list` inside: it should
show `werkmeister` as connected.

**1. A plain container, by hand.** Nothing Werkmeister-managed; the host only needs
the daemon up (`werkmeister machine setup` on macOS, else `werkmeister infra connect`).

```bash
docker run -it --rm \
  -v "$HOME/repos:$HOME/repos" -v "$HOME/features:$HOME/features" \
  -e HOME="$HOME" \
  -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' \
  -e WERKMEISTER_MCP_TOKEN="$(cat ~/features/my-feature/.werkmeister/token)" \
  --add-host host.docker.internal:host-gateway \
  -w "$HOME/features/my-feature" node:22 bash
```

Use `node:22`, not alpine, for the reason in the self-hosting list. Install `claude`
inside as you would anywhere. The smoke test is the same `initialize` POST as above.

**2. Docker Sandboxes (`docker sandbox run claude …`) or any other microVM agent runner.** <!-- name-check: ignore -->
Structurally it is shape 1 with a stronger wall: the agent runs in a VM with **its own
Docker daemon**, so even a socket mount would show it an empty engine, never the host's
compose containers. Port 3002 is the only way to drive Werkmeister from inside. Two
things to check against whatever product you use, since they vary and are not verified
here: that its network policy lets the VM reach the host gateway (the server refuses
nothing but a browser `Origin`, so an allow-rule for `host.docker.internal:3002` is all
it needs), and that it can mount `~/repos` *and* `~/features` at host paths rather than
only the directory you launched it from. `docker sandbox` is a Docker Desktop feature; <!-- name-check: ignore -->
on a machine whose Docker context is OrbStack or Colima it doesn't exist.

**3. A full VM with its own stack.** An OrbStack Linux machine, Lima, or a cloud box
running `werkmeister machine setup` end to end: its own `dockerd`, Caddy, `k8s-forwards` and
telepresence, with the only shared thing a kubeconfig. The compose files already map
`host.docker.internal:host-gateway`, so plain Linux `dockerd` works unchanged. This is
the one shape that isolates you from the host's *containers* as well as its daemon, and
it is a second complete install: `~/.werkmeister`, certificates, `/etc/hosts` and all. To use
the host's browser against it, point the host's `*.local.werkmeister.io` entries at the VM's
address instead of loopback, and copy the VM's CA into the browser's trust store. The
apps/werkmeister-mcp server isn't used here: the CLI runs natively inside.

Pick 1 when you want the agent off the host's Docker socket and nothing more. Pick 2
when the runner is already part of your workflow. Pick 3 only when a wrong `werkmeister
clean` or a runaway compose build must not be able to touch the host's engine at all.

## Port Allocation

### Feature Slot Ports

Each slot gets a range of 20 ports within a 100-port block:

```
Slot N: base = 11100 + (N-1) * 100
        range = base .. base+19
```

| Slot | Base Port | Range |
|---|---|---|
| 1 | 11100 | 11100–11119 |
| 2 | 11200 | 11200–11219 |
| 3 | 11300 | 11300–11319 |
| 4 | 11400 | 11400–11419 |
| 5 | 11500 | 11500–11519 |
| 6 | 11600 | 11600–11619 |
| 7 | 11700 | 11700–11719 |
| 8 | 11800 | 11800–11819 |
| 9 | 11900 | 11900–11919 |
| 10 | 12000 | 12000–12019 |
| 11 | 12100 | 12100–12119 |
| 12 | 12200 | 12200–12219 |

A service's specific host port = `base_port + port_offset`. For example, `frontend` (offset 1) in slot 3 = `11300 + 1 = 11301`.

The 80-port gap between each slot's 20-port range is reserved for future expansion.

### k8s Forward Ports

Fixed ports shared by all features:

| Port | Service | k8s Namespace | Remote Port |
|---|---|---|---|
| 9050 | redis | default | 6379 |
| 9051 | postgres | default | 5432 |
| 9052 | backend | default | 80 |
| 9053 | frontend | default | 8080 |

## Configuration Files

Machine config lives in `~/.werkmeister`, each workspace's generated state in `<workspace>/.werkmeister/`, and a repo's registry fragment in `<repo>/.werkmeister/services.yaml`. `~/.sandbox` and `.sandbox/` are the pre-rename names, and nothing reads them any more: the CLI stops and asks you to migrate when it finds `~/.sandbox` without `~/.werkmeister`. <!-- name-check: ignore -->

To move a machine off `~/.sandbox`, stop its workspaces and the shared infra, then run `werkmeister machine migrate` once. It moves `~/.sandbox` to `~/.werkmeister` and repoints every file that carries the old path: `config.yaml`, `env.sh`, the `~/.zshenv` block, `services.yaml`, the pr-watch schedule and each workspace's compose file. It refuses while a container the move would break is running, and a second run changes nothing. `--workspaces` also renames each workspace's `.sandbox/` to `.werkmeister/`; run `werkmeister workspace init` in each one afterwards so its generated text follows. `--check` reports what would change without writing. Pull and rebuild the CLI before you migrate: a CLI built before the move skips `.werkmeister/` fragments. <!-- name-check: ignore -->

### ~/.werkmeister/services.yaml (generated)

The central service registry: every service, with its repo, path, ports, k8s details and dependencies.

Generated by `werkmeister registry sync` from every `<repo>/.werkmeister/services.yaml`
(see "Writing a fragment"); `mcp_servers:` comes from Werkmeister's own defaults, `archetypes:`
from those plus any a fragment [declares](registry-fragments.md#archetypes), `repos:` is derived, and `~/.werkmeister/services.local.yaml` is merged last.

**Top-level keys:**

- **`services`**: Map of service name to service definition. Each service has:
  - `repo` (string | omitted): Repository name (directory name in workspace). Omit it, and set `image`, for an image-only service
  - `image` (string): Container image, default `node:22`. With no `repo` the service is **image-only**: no repo mount, no build, and the image's own CMD unless `command` is set (run with `/bin/sh -c`). Useful for a stock container such as `nginx:alpine` in a fixture workspace. Declare it in the machine `services.yaml` (or its overrides), not in a repo fragment, which always ties a service to its repo:

    ```yaml
    services:
      web:
        image: nginx:alpine
        internal_port: 80
        port_offset: 0
        command: nginx -g 'daemon off;'   # optional
    ```
  - `path` (string): Path within the repo (`.` for entire repo, `apps/frontend` for monorepo packages) <!-- docs-check: ignore -->
  - `type` (string): Service category: `web`, `api`, `graphql-subgraph` (also `graphql`, `subgraph`, `federation`), `graphql-gateway`
  - `internal_port` (int): Port the service listens on inside its container
  - `port_offset` (int): Offset within the feature slot range (0–19)
  - `k8s_deployment` (string | null): Kubernetes deployment name
  - `k8s_namespace` (string | null): Kubernetes namespace
  - `k8s_port` (int | null): Port the k8s pod listens on
  - `k8s_pod_prefix` (string | null): Pod name prefix for kubectl
  - `health_endpoint` (string): the health probe: an HTTP path, `redis`, `postgres` or `mysql` (MariaDB too) for a handshake, or `""` for TCP only. None needs credentials; outside the compose healthcheck the `mysql` probe ends with a login for user `w9r` that the server refuses, so a server that logs failed logins shows it. Unset means `/health` for the compose healthcheck, the k8s forward probe and the gate's baseline row alike
  - `monorepo` (string | null): `turbo` or `nx` if part of a monorepo
  - `setup_service` (string | null): Required setup service name
  - `memory_limit` (string): Docker memory limit (e.g., `2G`, `2560M`)
  - `memory_reservation` (string): Docker memory reservation
  - `environment` (map | null): Additional env vars for the service
  - `command` (string | null): Custom startup command
  - `depends_on` (list | null): Service dependencies
  - `extra_services` (map | null): Sidecar containers, each with `image` and optional `command`, `internal_port` (default 6379), `cpus`, `environment`, `extra_volumes` (as for a service) and `health_endpoint`. That last one is read as on a service (an HTTP path, `redis`, `postgres`, `mysql`, or `""` for a TCP connect); unset means `redis`. With no `internal_port`, `postgres` is probed on 5432 and `mysql` on 3306. A bare volume name is shared per feature: every container in the feature that names `pgdata` mounts the one `<feature>-pgdata`. So give each sidecar's data dir its own name (`backend-pgdata:/var/lib/postgresql/data`). Generation refuses a sidecar's named volume that any other container also mounts, unless the sidecar mounts it read-only (`:ro`). A sidecar is its own compose service and container, so generation also refuses a sidecar name that two services declare, or that a service or setup service in the feature already has
  - `dockerfile` (string | null): Dockerfile in the service's `path`, built into the service's image and tagged `image:` (a local tag, never pulled)
  - `node_modules_volume` (bool): Whether to use a named volume for node_modules
  - `extra_volumes` (list | null): Additional volume mounts: a host path (`${REPO}/.git:/app/.git:ro`), a bare name for a per-feature named volume (`turbo-cache:/app/.turbo`, created as `<feature>-turbo-cache`), or `^name` for one volume every feature shares (`^werkmeister-pnpm-store:/pnpm-store`). A shared volume is created on `werkmeister feature up` and declared `external`, so no feature's `down --volumes`, close-out or `clean` removes it; drop it by hand with `docker volume rm <name>`
  - `caches` (list | null): Keys in the registry's `caches:`. Unset, a service gets its archetype's `caches` plus every cache whose `detect` file is in its directory or a parent up to its repo root; a list replaces both, and `[]` opts out

- **`infrastructure`**: Infrastructure services (redis, postgres) with k8s forward ports
- **`setup_services`**: Optional per-monorepo install/build steps that run before a repo's services start
- **`caches`**: Build and package caches shared by every workspace, keyed by name. Each has a container `path`, the `env` that points the tool at it, the `detect` files (e.g. `yarn.lock`) that attach it, and at most one of `max_age` (`<N>d`, used by `werkmeister cache prune`) or `prune` (a command run in a throwaway container, `image:` default `node:22`). It lives in the shared volume `werkmeister-<key>` (or `volume:`), or in a host dir with `host:`. `turbo` and `pnpm-store` are built in; a repo's fragment may add caches but not redefine those. Example: `yarn-cache: {path: /yarn-cache, env: {YARN_CACHE_FOLDER: /yarn-cache}, detect: [yarn.lock], max_age: 30d}`
- **`repos`**: Repo-to-service mapping with `path_mappings` for monorepos

### ~/.werkmeister/ports.yaml

Port allocation scheme:

```yaml
feature_slots:
  count: 12          # Feature slots (default 12; raise it)
  base_port: 11100   # Starting port for slot 1
  ports_per_slot: 20  # Ports available per slot
```

(k8s forward listen-ports live per-service in `services.yaml` as
`k8s_forward_port:`, the single source of truth for the forward table.)

### k8s forward table (in services.yaml)

The k8s port-forward table is not a separate file: each forwarded service in
`services.yaml` carries its forward fields inline:

```yaml
services:
  backend:
    k8s_forward_port: 9052   # Host/container listen-port (the 9000-range)
    k8s_port: 80             # Port on the k8s Service (remote)
    k8s_namespace: default
    k8s_pod_prefix: backend
    health_endpoint: /health
  frontend:
    k8s_forward_port: 9053
    k8s_port: 8080
    k8s_namespace: default
    k8s_pod_prefix: frontend
    health_endpoint: /
infrastructure:
  postgres:
    k8s_forward_port: 9051   # no health_endpoint → TCP-only health check
```

A service whose forward/alias name differs from its service key can set
`k8s_forward_name:` to override it.

Both runtime consumers of this table are **generated** from `services.yaml` by
`werkmeister infra connect` (`packages/werkmeister-core/src/k8s_forwards.ts`) under `~/.werkmeister/infra/`:
the container's forward list is written to `k8s-port-forward/forwards` (mounted at
`/tmp/forwards`, read by `entrypoint.sh`), and the `k8s-forwards` service's
`ports:`/`aliases:` are written to `compose/k8s-forwards.override.yml`, which every
`docker compose` call the CLI makes passes as a second `-f`. The shipped
`shared-infra.yml` is never modified.
The "shipped shared-infra.yml" tests in `apps/cli/src/lib/__tests__/k8s_forwards.test.ts` fail if the committed
`shared-infra.yml` drifts out of sync. To add or change a forward, edit only
`services.yaml` and run `werkmeister infra connect`.

### ~/.werkmeister/config.yaml: models

Which model a workspace runs is werkmeister's choice, by tier, never the harness's own default. `--model` on `workspace new` / `workspace init` takes a tier (`small`, `mid`, `frontier`, `advanced_frontier`) or an explicit model (an alias or full id); blank means `models.default_tier`. The tier resolves once, at create or init, and the resolved model is written to `.werkmeister/workspace.yml` and `.claude/settings.json`, so changing this block affects new workspaces only.

```yaml
models:
  default_tier: frontier        # optional; built-in frontier
  claude:                       # one block per harness id: claude, opencode, codex
    mid: claude-sonnet-5-5      # overrides one tier; the others keep the built-in
  codex:
    frontier: <an OpenAI model id>
```

Built-ins, used for every tier the block leaves out:

| harness | small | mid | frontier | advanced_frontier |
|---|---|---|---|---|
| claude | haiku | sonnet | opus | claude-fable-5-1 |
| opencode | anthropic/claude-haiku-5-5 | anthropic/claude-sonnet-5-5 | anthropic/claude-opus-5-5 | anthropic/claude-fable-5-1 |
| codex | — | — | — | — |

A tier with no model for the workspace's harness fails create, and init of a workspace that records no model yet, with the key to set (`models.codex.frontier`). The generic `mcp` harness and `cursor` (Grok picks its own default) take no tier, so their workspaces are not resolved. `werkmeister machine config` prints the merged tiers, each set value marked `(YAML)`. Workspaces created before this record no model: `werkmeister machine migrate` (or each one's next `workspace init`) writes the default tier's model and names it.

### ~/.werkmeister/config.yaml: harness

The agent CLI for calls that belong to no workspace: refining a prompt, filling the create form from an issue, `werkmeister machine detect --assist` and PR reconcile.

```yaml
harness: codex      # claude (the default), codex or opencode
```

Workspaces don't follow it: each has its own `harness:`, and a new one still starts on Claude unless told otherwise. Set it by hand, or answer `werkmeister machine setup`, which asks only when `claude` is not on PATH and another harness is. A change applies from the next call. An unknown name warns and uses Claude, and `werkmeister machine config --check` reports it. What each harness can answer and needs installed: [The machine's default harness](harnesses.md#the-machines-default-harness).

### ~/.werkmeister/config.yaml: workspace_ask_rules

A Claude workspace in a repo with a built CLI gets `permissions.ask` rules (`workspaceAskRules` in `hooks_gen.ts`), so these commands stop for the person even in auto mode. They cover the `--exec-runs` forms of `with-fixture-workspace` (on the host and through `docker exec *`) and `internal fixture`, which run the registry's rows on the host. They also cover `internal branch-cli` (as `werkmeister` and `w9r`), which runs the worktree's build on the host. That is 8 rules in the werkmeister repo, none elsewhere. A workspace missing them is repaired by its next `feature up`, `feature up --service` or `machine migrate`.

`with-temp-home … node --test*` and its `docker exec *` form run any file, one the agent just wrote too. They are never pre-approved, but by default nothing forces them to prompt: auto mode decides, under the threat model in [context-strategies.md](context-strategies.md). Forcing a prompt on every core test run slowed autonomous runs. To make the six `node --test` forms ask on this machine:

```yaml
workspace_ask_rules: true      # default false
```

The `--exec-runs` asks always stay: with no ask, the pre-approved `with-fixture-workspace:*` and built-CLI allow rules would run the registry's rows on the host with no prompt at all. Only the YAML boolean `true` turns the `node --test` asks on. A missing key, `false`, a string such as `"true"` or `on`, or an unparseable file leaves them off. Each workspace's next `workspace init`, `feature up`, `feature up --service` or `machine migrate` then adds or removes them to match, removing only the ones werkmeister recorded writing (`.werkmeister/claude-permissions.json`) and keeping any you added by hand. `machine setup` and `machine config` keep the key when they rewrite config.yaml. There is no per-workspace override: `.werkmeister/workspace.yml` is in the agent-editable record folder, so the agent could turn its own asks off.

### ~/.werkmeister/config.yaml: acp_conversation

`werkmeister internal acp` sends the daemon the conversation of a session inside a workspace: prompts, replies, tool call titles and states, and permission requests. The daemon holds it in memory only: up to 512 kB per session and 32 MB in all, oldest dropped first. A workspace's own token reads only that workspace's sessions; the machine token reads all. To send only the one-line activity:

```yaml
acp_conversation: false      # default true
```

Any value other than `true`, or a file that does not parse, also turns it off. The relay reads the key when it starts, so a change applies to the next session. With `false`, [VS Code's Agents window](surfaces/vscode.md#follow-sessions-in-the-agents-window) lists no sessions either.

### ~/.werkmeister/config.yaml: next_wave

<a id="next-wave-machine"></a>Runs one wave on several machines: each machine starts only the tickets meant for it. Leave it out when one machine runs the whole wave.

```yaml
next_wave:
  machine: mac                 # this machine starts work labelled wave-mac
  machines:                    # optional: read by /triage, so only the machine that runs it needs this
    mac: anything, and work that needs a person at hand
    ec2: only changes in the werkmeister repo, and Linux-only bugs
```

Names are lowercase letters, digits and single hyphens. With `machine` set, `werkmeister issue ready` sorts tickets by their `wave-*` labels, on Jira and GitHub alike:

| The ticket's `wave-*` labels | On machine `mac` |
|---|---|
| `wave-mac` | listed |
| none | listed: no machine has it yet, so `/next-wave` asks before starting it |
| `wave-mac` and another | listed, and `/next-wave` asks |
| only others, such as `wave-ec2` | left out; a line on stderr says how many, and their labels |

Any label starting with `wave-` counts as a machine label once `machine` is set. A group's label sits on its lead, and the whole group follows it.

`/triage` gives each group and each ungrouped ticket a machine from the `machines` descriptions, and writes the labels after you approve. It also writes one wave plan for all machines, `next-wave-plan.md` in the workspaces root: what each machine starts and what waits. `/next-wave` reads it. An invalid setting stops `issue ready`, and `werkmeister machine config --check` names what is wrong.

This replaces a hand-written "Two-machine waves" section in the root `CLAUDE.md`: once each machine has the setting, delete that section. The rules it held about building from one commit and releasing once are in the `/next-wave` skill.

### ~/.werkmeister/config.yaml: overrides.standards_dir

The checkout of your organization repo: one git repo that holds the config a team shares. The key names the whole repo, not only its standards.

```yaml
overrides:
  standards_dir: ~/repos/acme-standards   # default: ~/.werkmeister/standards
```

Coding standards sit at the root of that folder. Shared archetypes, work types, skills and project defaults sit in its `.werkmeister/` folder. Services stay in each repo, and machine settings stay in `~/.werkmeister/`. Secrets never go in it. [The organization repo](teams.md#the-organization-repo) shows the layout and what belongs where.

**Clone it directly under `paths.repos_root`.** `werkmeister registry sync` finds archetypes only in main checkouts there. When the organization repo is somewhere else and has a `.werkmeister/services.yaml`, the sync warns that it did not read that file. The other kinds are read from `standards_dir` wherever it is. After moving the checkout, change `standards_dir` and run `werkmeister machine setup`, which offers Claude Code read access to the new folder.

**Which one wins** when the same name is defined twice:

| Kind | Order, strongest first | The same name twice |
|---|---|---|
| Standards | the organization repo, then a repo's own `.werkmeister/standards/` | The organization's is used, and `werkmeister standards check` reports an error. A repo can [opt out by name](registry-fragments.md#choosing-standards) |
| Archetypes | `~/.werkmeister/services.local.yaml`, then all others as equals: built-in, organization and repo | The sync fails and names both owners. Only `services.local.yaml` may change fields of an existing one ([Archetypes](registry-fragments.md#archetypes)) |
| Work types | the workspace's repos, your own `~/.werkmeister/workflows/`, the organization repo, then built-in | The first one found replaces the rest whole ([Where werkmeister looks](icm-workflows.md#where-werkmeister-looks)) |
| Skills an archetype lists | the organization repo and built-in, as equals | An error, and neither is copied |
| Projects | your `config.yaml`, then the organization repo | Merged field by field ([Shared projects](#shared-projects)) |

### ~/.werkmeister/config.yaml: overrides.workspace_repo

The GitHub repo that holds each workspace's record branch. `werkmeister machine setup` asks for it and clones it to `<repos_root>/<name>`, where `<name>` is the repo's own name. For `acme/werkmeister-workspace` that is `<repos_root>/werkmeister-workspace`.

An older setup always named that folder `sandbox-workspace`. Such a clone stays in use, and setup never moves it, because every open workspace is a git worktree of it. If both folders exist, the one whose `origin` is the configured repo is used. <!-- name-check: ignore -->

To move an old clone to the new name yourself:

```bash
cd <repos_root>
mv sandbox-workspace <name>                              # name-check: ignore
git -C <name> worktree repair <path of each open workspace>
```

If `<repos_root>/<name>` is already a clone of some other repo, werkmeister stops and says so. It never changes that folder.

### Optional integrations

None of these are required; each turns on only when configured.

#### Issue tracker

Each project names its tracker, Jira or GitHub (see [Projects](#projects)); a workspace's issue ID
is a Jira key like `SW-12` or, on GitHub, `owner/repo#n`, and issues are filed in the registry
repos, each under the owner its clone's `origin` names. There is no machine-wide tracker:
`overrides.issue_tracker`, `overrides.issue_statuses` and the `jira:` block are gone, and `machine
setup`, `machine config` and `machine migrate` move an existing machine to projects by themselves
(see [Issue trackers § Upgrading](issue-trackers.md#upgrading-from-one-machine-wide-tracker)).

Issues about Werkmeister itself go to GitHub (`jbbz-sandbox/werkmeister`) unless
`overrides.werkmeister_issues_project` names a Jira project key (e.g. `SW`): the generated
issues guide then sends them there with `werkmeister issue create`, using the site and login of
the project with that key, else the default Jira project's.

A Jira project's site is an `https` URL on the default port (Atlassian Cloud) and every Jira
project needs a token; the Atlassian MCP is no longer a fallback. For each tracker's setup (the
Jira token, GitHub's `gh auth`), see [Issue trackers](issue-trackers.md).

Read or update an issue in the configured tracker from the command line:

```bash
werkmeister issue view [ref] [--json]                                # print the issue (--json: as JSON)
werkmeister issue update [ref] --status <name> --comment <text>      # either option alone works too
werkmeister issue create --project <KEY> --type bug|feature|task --title <text> --body-file <path|->  # Jira: file one, print its URL
    [--component <name>] [--relates <issue>] [--blocks <issue>] [--blocked-by <issue>] [--no-group]
```

`create` needs the Jira REST token and maps `bug`/`feature`/`task` to Bug/Story/Task; a project
without that type gets a Task labelled with it. Write the body and `--comment` in Markdown: headings,
lists, bold, code spans, fenced blocks and links are converted to Jira wiki markup on the way in.
GitHub issues are filed with `gh issue create`.

`create` also places the new issue, so it doesn't wait for the next triage:

- **Component:** `--component`, else the one component whose `paths` cover the files the body names.
  The list is `repo.components` of the project's `repos:`, else of the workspace's repos when the
  workspace belongs to that project. When the files match none or several, it stays empty and the
  command says why.
- **Rank**, on a project with a `board:`: just below the lowest open issue it `--relates` to, else at
  the bottom of its own priority. It never goes above work of a higher priority or below To Do work
  of a lower one. `--blocks` ranks it above that issue and `--blocked-by` below it; both
  also add the link.
- **Group:** it joins an open group (triage's `Grouped PR` comment) with the same component and work
  type when both name the same function, the group's lead has not started, the group is under
  `group_cap` (15 when unset) and nothing open blocks the new issue. `--no-group` keeps it out.

A body that says `Depends on <KEY>` needs that key in `--blocked-by`; without it nothing is filed. Once
the issue exists, a placement step that fails is a warning and the command still exits 0:
`/next-wave` asks about what is left.

`ref` is optional inside a workspace, where it defaults to the workspace's `issue_id`. On GitHub,
`--status closed` or `done` closes the issue, `open` reopens it, and any other status is added
as a label.

#### Projects

A project is where a workspace's tickets come from: a tracker with its scope, and optionally a
board and its own status names, and optionally the repos whose work it tracks. It holds no
services. Every workspace records its project, and a machine needs at least one. Add them with
`werkmeister project add` or in `machine setup` section 5, not by hand; you add `repos:`
(see [A repo's project](#a-repos-project) below) and `known_issues:` in config.yaml yourself.

```yaml
projects:
  werkmeister:
    tracker: { id: jira, site: https://jory.atlassian.net, email: you@jory.org, project: SW }
    board: { id: 42, ready: Selected for Development }   # optional: a board in that tracker
    issue_statuses: { in_review: In Review }         # optional: starts from the tracker's defaults
    repos: [werkmeister]                             # optional: checkouts whose new workspaces take this project, and whose components `issue create` uses
    group_cap: 15                                    # optional: the group size for /triage and `issue create`, shown in the root CLAUDE.md
    known_issues: KI                                 # optional, Jira only: the Jira project for this project's known issues
    default: true                                    # optional: at most one project
  acme:
    tracker: { id: github, org: acme, repos: [acme/web, acme/api] }   # org and repos optional
    board: { id: 3, ready: Ready }                   # a GitHub Projects number owned by org
```

Names are lowercase letters, digits and single hyphens.

**Known issues.** `known_issues` names a second Jira project on the same site for one-off problems that
don't meet the bar for a ticket. The post-mortem records them there instead of in the workspaces root's
`KNOWN-ISSUES.md`, so every machine sees the same list and a repeat becomes a ticket. `werkmeister issue
search` looks there too, closed ones included. Create the Jira project first, with a `Done` status, then
add the key and run `werkmeister machine config --check`. An existing `KNOWN-ISSUES.md` is still searched,
and `/triage` empties it over time. Without the key, known issues stay in that file.

<a id="shared-projects"></a>**Shared projects.** A team keeps the fields that are the same for everyone in one file,
`.werkmeister/projects.yaml` in the repo `overrides.standards_dir` points at. It has the same shape as `projects:` above:

```yaml
# <standards_dir>/.werkmeister/projects.yaml
projects:
  werkmeister:
    tracker: { id: jira, site: https://jory.atlassian.net, project: SW }
    board: { id: 42, ready: Selected for Development }
```

Each person's config.yaml then holds only what is theirs. `werkmeister project add` writes it:

```yaml
projects:
  werkmeister:
    tracker: { email: you@jory.org }
    default: true
```

- Entries match by name. A field you set in config.yaml wins over the shared one. The fields of `tracker`, `board` and
  `issue_statuses` are taken one by one; a list (`repos`) replaces the whole shared list. An entry of yours with another
  `tracker.id` is a separate project, and takes nothing from the shared one.
- A shared Jira project loads once you add your email. Until then werkmeister skips it with a warning, and
  `werkmeister machine config --check` names what is missing. A shared GitHub project loads for everyone.
- The shared file must hold no email, no `default` and no key that looks like a secret (`token`, `password`, `auth` and the like).
  If it does, werkmeister ignores the whole file and names the key. Run `werkmeister standards check --tree <dir>` on a
  change to it before you merge: it fails on the same things.
- No command copies shared fields into config.yaml. To change or remove a shared project, edit the shared file.

**The tracker.**

- **Jira** needs `site` (an `https` URL on the default port, no trailing slash: Atlassian Cloud)
  and `email`. `project` (the key) is optional; without it the project holds any key on that site,
  but `issue ready`, triage and next-wave need it and say so. The token is one per site in
  `~/.werkmeister/secrets.env` as `JIRA_API_TOKEN_<SITE>`, never in config.yaml.
  `JIRA_BASE_URL` / `JIRA_EMAIL` / `JIRA_API_TOKEN` in the environment apply to a project only when
  `JIRA_BASE_URL` equals its site.
- **GitHub** takes `org`, `repos`, both or neither. The scope is `repos` when given, else the
  registry repos whose clone's `origin` owner is `org`, else (neither) every registry repo. A
  `board` needs `org`.
- **A board** decides what is ready and in what order: `ready` names the column whose items are
  ready to start, and the board's own rank orders them. There is no default column. On Jira,
  `issue create` ranks the issue it files on it. Status moves use `issue_statuses`, not the board.

**The `project` command.**

```bash
werkmeister project list [--json]
werkmeister project add [<name>]      # interactive; Jira asks for the site token once, signs in, then saves
werkmeister project remove <name>     # refuses while a workspace records it
werkmeister project default <name>
eval "$(werkmeister project env <name>)"   # exports JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN for scripts
```

`add <existing name>` stores a missing site token, or completes a project migration left incomplete or your team
shares. With no name, `add` offers the shared projects you haven't completed.

**Which project a workspace uses.** A workspace records `project:` in `workspace.yml`, and its
issue link, status moves and `pr open` / ship updates go to that project's tracker with its status
names (the tracker's defaults for any it leaves out). With no recorded project, an issue ref goes
to the project whose scope holds it:

```mermaid
flowchart TD
    A[Issue ref] --> B{project: in workspace.yml?}
    B -->|yes| Z[That project]
    B -->|no| C{Projects whose scope holds the ref}
    C -->|one specific scope| Z
    C -->|several specific scopes| E[Error: pass --project]
    C -->|only catch-alls| D{A default among them?}
    D -->|yes| Z
    D -->|no| E
    C -->|none| F{default: true project?}
    F -->|yes| Z
    F -->|no| G{Only one project?}
    G -->|yes| Z
    G -->|no| H[Error: lists projects, werkmeister project add]
```

A specific scope (a Jira key, or a GitHub `org` / `repos`) beats a catch-all (no key, or neither
`org` nor `repos`). Commands that act on an issue throw when no project fits; display-only places
(issue links, the dashboard pills) show no link instead.

<a id="a-repos-project"></a>**A repo's project.** `repos:` on a project lists checkout names
(folders under `repos_root`, as `--repos` takes them). It is not GitHub's `tracker.repos`, which is
the issue scope (`owner/repo`). A workspace created with no issue ref and no `--project` records the
project its repos are mapped to: the `--repos` repos and the repos of its `--services`. Repos mapped
to different projects fail the create, naming each repo's project, until `--project` picks one.
With no mapping, nothing is recorded and the default project applies, as before. An issue ref or
`--project` always decides first. `werkmeister machine config --check` names a bad `repos:` list.

**Creating a workspace.** `werkmeister workspace new --issue-id <ref> [--project <name>]`; the create
form and the wizard ask for the project after the repos, defaulting it to the issue's project, else
to the chosen repos' mapped project. The ref is checked with that project's tracker.

**What is ready next.** `werkmeister issue ready [--project <name>] [--json]` lists a project's
open work in priority order. With a board, it is the board's `ready` column in board rank; without
one, the scope's issues not yet started (Jira: `statusCategory = "To Do"` by priority then rank;
GitHub: each scoped repo's open issues without the project's `in_progress` or `in_review` label,
oldest first). A workspace's issue moves to In Progress when the workspace is created, so another
machine's list leaves it out. On a GitHub Projects board, create adds the `status: in progress`
label but leaves the card in the board's ready column, so the list is that column without the cards
whose issue has the project's `in_progress` or `in_review` label. The project is `--project`, else the workspace's, else
the `default: true` one, else the only one. The `next-wave` plugin skill reads its tickets from it.
The `triage` skill reads the project's `project` key (Jira) or `org` (GitHub) and `board.id` from
`projects:`, and needs a board. On GitHub the board's item order is the rank, and priority and work-in-progress status
are `priority:` and `status:` labels. Jira needs the site's REST token (`JIRA_API_TOKEN_<SITE>` in secrets.env,
[Issue trackers § Jira](issue-trackers.md#jira-api-token)); the scripts get it through
`eval "$(werkmeister project env <name>)"`. A GitHub board needs the `read:project` token scope
(`gh auth refresh -s read:project`); triage also needs `project` to reorder it (`gh auth refresh -s project`).
`issue ready` reads every issue on Jira. On GitHub it stops at 200 board items, or 100 issues per repo with no board.
With [`next_wave.machine`](#next-wave-machine) set, it leaves out work labelled for another machine.

`werkmeister machine config --check` names each invalid project; an invalid project is skipped with a
warning. `werkmeister infra connect` and `setup --check` print one sign-in line per project.

#### Slack review requests

The dashboard's "Request review" button posts to Slack. Set both
`WERKMEISTER_REVIEW_SLACK_TOKEN` (a bot token with `chat:write`) and
`WERKMEISTER_REVIEW_SLACK_CHANNEL` (the channel id). Without them the button reports that Slack
is not configured.

#### Telepresence intercepts

Intercepts are on by default, so the `/workspaces` pane, `feature status` and `feature down`
run `telepresence` to read or leave them. To keep werkmeister from starting telepresence at all
(for example, when a process monitor alerts on every start), set:

```yaml
overrides:
  telepresence: false   # ~/.werkmeister/config.yaml
```

The pane, `feature status` and the MCP `intercepts` tool then show no intercepts,
`feature down` leaves none, and `werkmeister infra intercept` fails with `TELEPRESENCE_DISABLED`.
An intercept that was live when you turned it off stays in place: remove it with
`werkmeister infra intercept <feature> --leave -s <service>`, which still runs. Remove the line
to turn intercepts back on.

#### GraphQL federation

When a service in the registry has a GraphQL type (`graphql-subgraph`, `graphql`, `subgraph`,
`federation`), `werkmeister feature up` writes
`<workspace>/.werkmeister/supergraph-config.yml` listing each subgraph's URL for your gateway.
Registries without a subgraph get no file.

## Generated Files

When you run `werkmeister feature up <feature>`, `compose.yml` and `.env` are generated at the feature's workspace root, plus `supergraph-config.yml` under `<workspace>/.werkmeister/` when the registry has a GraphQL subgraph:

### compose.yml

Workspaces generated before this name (`docker-compose.yml`) are renamed on the next `werkmeister workspace init` or `werkmeister feature up`; until then `down`, `logs` and `close-out` still read the old name. The running stack is unaffected, because Compose keys it by the file's `name:`, not its path.

Per-feature Docker Compose stack containing:
- **Network**: An isolated bridge network named `werkmeister-<feature>`
- **Setup services** (if needed): Node.js containers that install monorepo dependencies before application services start
- **Application services**: One container per local service with:
  - Source code mounted from the workspace
  - Port mapping from the feature's slot range to the service's internal port
  - Environment variables with resolved URLs for all services (Docker DNS names for local services, `k8s-forwards:9xxx` for k8s services)
  - Memory limits from `services.yaml`
  - Health checks using `curl` to the service's health endpoint
  - `depends_on` the setup service (with `service_healthy` condition)
- **Networks**: Feature containers join both the feature-specific network (`werkmeister-<feature>`) and the `werkmeister-shared` network, enabling communication with shared infrastructure (k8s-forwards, caddy, and jaeger / redisinsight when enabled)

### .env

Environment file loaded by Docker Compose, containing:
- `WERKMEISTER_FEATURE`, `WERKMEISTER_SLOT`, `COMPOSE_PROJECT_NAME`
- Node.js version and environment settings
- Resolved URLs for every service (e.g., `FRONTEND_URL=http://frontend:3000`)
- Database connection strings pointing to shared infrastructure (e.g., `REDIS_URL=redis://redis:6379`)

### supergraph-config.yml

Optional: generated only when a service has a GraphQL type (`graphql-subgraph`, `graphql`, `subgraph`, `federation`). It lists each subgraph's URL for an Apollo-compatible gateway; local services point to slot ports and remote services to k8s forwards.

## Environment Variables

| Variable | Used By | Default | Purpose |
|---|---|---|---|
| `WERKMEISTER_ROOT` | CLI, all commands | Auto-detected from script location | Root path of the Werkmeister repository. Set from `~/.zshenv` (not `~/.zshrc`) so non-interactive shells (Claude Code's Bash tool, cron, MCP servers) can see it. |
| `WERKMEISTER_DEBUG` | CLI dispatcher | (not set) | When set to any value, print full stack traces on errors |
| `WERKMEISTER_WORKSPACES_ROOT` | config, detect | `~/workspace` | Root directory containing feature workspaces. Set from `~/.zshenv` (not `~/.zshrc`) for the same non-interactive-shell reason as `WERKMEISTER_ROOT` above. Deprecated aliases (kept for back-compat, removed in v2): `WERKMEISTER_WORKSPACE_ROOT` (singular form), `WORKSPACE` (legacy), `VIBE_WORKSPACES_ROOT` (pre-VK-decoupling). |
| `WERKMEISTER_FEATURE` | test command, .env | (not set) | Set in the environment of Playwright test processes |
| `WERKMEISTER_SLOT` | test command, .env | (not set) | Set in the environment of Playwright test processes |
| `GITHUB_AUTH_TOKEN` | .env, containers | (required) | GitHub token for npm registry access |
| `POSTGRES_INSTANCE` | .env | (required) | Cloud SQL Proxy instance connection string |

## File Paths Reference

### Werkmeister Repository

| Path | Description |
|---|---|
| `apps/cli/werkmeister` | Launcher: resolves a node runtime and execs `dist/main.js`. |
| `apps/cli/src/main.ts` | CLI dispatcher |
| `apps/cli/src/commands/` | Command modules (up, down, status, etc.) |
| `apps/cli/src/lib/` | CLI-only helpers (config, gate, PR guard, wizard); the shared engine (detect, slots, generate, docker, k8s, caddy) is in `packages/werkmeister-core/src/` |
| `~/.werkmeister/services.yaml` | Service registry (generated by `werkmeister registry sync`) |
| `~/.werkmeister/ports.yaml` | Port allocation scheme |
| `apps/cli/infra/compose/` | Shared-infra compose file, the k8s-port-forward image, redisinsight config, container scripts |
| `apps/cli/infra/compose/k8s-port-forward/` | Dockerfile and entrypoint for containerized k8s port-forwards |
| `apps/cli/infra/templates/` | nunjucks templates for per-feature file generation |
| `apps/cli/infra/compose/shared-infra.yml` | Shared infrastructure (k8s-forwards, caddy; opt-in jaeger, redisinsight) |
| `~/.werkmeister/infra/proxy/Caddyfile` | Generated Caddy config (never inside the package) |
| `apps/cli/infra/proxy/ui/index.html` | Feature selector web UI |
| `apps/cli/bin/` / `bin/` | Setup helper scripts (`generate-certs.sh`; `setup-telepresence-cluster.sh`) |
| `apps/cli/dist/` | Compiled CLI (esbuild bundle; `apps/cli/werkmeister` execs `dist/main.js`, gitignored) |
| `package.json` / `pnpm-workspace.yaml` / `pnpm-lock.yaml` | Workspace metadata, the workspace globs and the pinned dependency lock (pnpm workspaces, root-level) |

### User Home Directory

| Path | Description |
|---|---|
| `~/.werkmeister/slots.json` | Active slot assignments for all features |
| `~/workspace/<feature>/` | Feature workspace containing repo worktrees |
