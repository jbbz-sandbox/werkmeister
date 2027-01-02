# CLI reference

Every command runs as `werkmeister` (or `w9r`), which `npm link` (run in `apps/cli`) or a global install puts on your PATH; from a bare checkout use the `apps/cli/werkmeister` wrapper script. The examples below use `werkmeister`. Run `werkmeister --help` for a list of commands, or `werkmeister <command> --help` for one command's help.

Every command and option, grouped as `werkmeister --help` groups them. Each command's text below comes from its `apps/cli/src/commands/<command>.help.md`, which its `--help` also prints; `pnpm run docs:gen` writes this section, so edit the help.md, not this page.

## Commands

<!-- generated:cli-reference -->

### Features

#### werkmeister feature up

Detect services, allocate slot, generate config, start containers

`werkmeister feature up [feature]`

- `-w, --workspace <path>`: Path to directory containing repo checkouts. Default: ~/workspace (override with paths.workspaces_root in ~/.werkmeister/config.yaml).
- `--dev`: Run the file watchers in cli/library/extension containers, which otherwise idle.
- `--service <name>`: Start only this service and wait for it, the way the PR gate does — including one behind the on-demand profile. `feature stop` stops it.

The local services come from the workspace's `.werkmeister/workspace.yml` (via `werkmeister workspace init`), not from a flag.

**What it does:**

1. Loads the service registry and port configuration, and stops with a clear message if a secret one of the workspace's services needs is missing
2. Resolves the workspace (`--workspace`, else `paths.workspaces_root` from the config, else the nearest enclosing repo's parent, else `~/workspace/`) and reads its local services from the `SERVICES=` line `werkmeister workspace init` wrote to the workspace `.env`
3. Allocates a slot (1–12) if the feature doesn't already have one
4. When the workspace has local services, checks the host's memory and CPU budget (`werkmeister budget status`). If the feature doesn't fit it waits in a queue and starts when another feature stops. On macOS every start also waits while the Mac's own 1-minute load is over `budget.host_load_mac` (default 4 × CPUs, `0` off), and starts once it falls. A start that fits goes ahead of a queue head that doesn't, unless that head is a gate's start or has waited 5 minutes. A queued whole-feature head that would fit holds nothing: only another feature stopping starts it. The queue head may stop features whose session is idle or waiting on a person, oldest first, and says which: a service start at once, a plain `feature up` after 5 minutes. Waiting means a question or a plan; a permission prompt is mid-turn and doesn't count. A person's own workspace is stopped only once its question is 5 minutes old, and never while one of its sessions is mid-turn. It never stops a feature started in the last 5 minutes, whose session may not have had its first turn yet; only a person's start can. A feature a person starts may also stop working autonomous ones (`budget.preempt: false` turns all of it off). A `--service` start that has to wait while an autonomous workspace's feature already runs containers stops them first, so it holds nothing while it waits, then starts them again with the new service
5. Generates per-feature files in the feature's workspace:
   - `compose.yml` — Docker Compose stack definition (workspace root)
   - `.env` — Environment variables with resolved service URLs (workspace root)
   - `<workspace>/.werkmeister/supergraph-config.yml` — GraphQL federation config (only when a service has a GraphQL type: `graphql-subgraph`, `graphql`, `subgraph` or `federation`)
6. Verifies k8s port-forwards are healthy (restarts if needed), only when a local service needs the cluster
7. Starts containers with `docker compose up -d --build --remove-orphans`
8. Regenerates `~/.werkmeister/infra/proxy/Caddyfile` and reloads Caddy (or starts it, when something here is routed)
9. Warns about routed hostnames that do not resolve to 127.0.0.1 on this machine and prints the `/etc/hosts` line to add (the command still succeeds)

**Output example:**

```
=== werkmeister up: my-feature ===

[info] Loading configuration...
[ok]   Allocated slot 1 for 'my-feature'

  Local services: backend, frontend

[info] Checking k8s port-forwards...
[info] Starting containers...
[info] Configuring reverse proxy...

=== Feature 'my-feature' is ready ===

  URL:     https://frontend.local.werkmeister.io
  Cookie:  X-Feature=my-feature
  Slot:    1 (ports 11100-11119)

  Local services:
    * backend -> localhost:11100
    * frontend -> localhost:11101

  k8s services: (everything not listed above)

  Useful commands:
    werkmeister feature status            # view all features
    werkmeister feature logs my-feature    # tail logs
    werkmeister feature test my-feature    # run Playwright tests
    werkmeister feature down my-feature    # tear down
```

**If the workspace lists no services**, the command still proceeds — the feature is registered and routes entirely to k8s. To add services later, list them in `.werkmeister/workspace.yml`, rerun `werkmeister workspace init`, then `werkmeister feature up`.

**If the feature has to wait for capacity**, the command exits 75 without starting containers. It prints `=== Feature '<name>' is waiting for capacity (position N) ===`, who holds the budget, what the start needs against what is free, and the head it waits behind. A paused holder whose session waits on a person is named with the step that frees it: answer its question, or stop it from the pane. The feature stays queued and starts by itself when room frees, and its session is told to continue. A `--service` start first prints the same lines with its longest wait, then waits up to 20 minutes (not at all when only such holders could make room). After that it exits 75 the same way and stays queued: it starts by itself when room frees, and a rerun keeps its place. One that stopped the feature's running containers to wait does not stay queued: `werkmeister feature up` starts the feature again. A `--service` start while the whole feature waits replaces that wait: the feature leaves the queue for its whole start and starts just that service. Exit 75 means no capacity yet, not a failure. `werkmeister budget status` shows the queue.

**If Docker isn't answering**, the command says so after 5 seconds and keeps trying for 2 minutes. If Docker answers in that time, it carries on. If not, it exits 75 having started nothing: restart Docker, then rerun it. A restart stops every workspace's containers.

**What a queued session can do.** While its whole feature waits (`.werkmeister/waiting.json`), the werkmeister hook denies the session's commands that need its containers or the CPUs. Those are the ones that run `docker`, `pnpm`, `npm`, `npx`, `node`, `turbo`, `vitest`, `with-temp-home`, `with-fixture-workspace`, `werkmeister feature restart`, `pr gate` or `pr open` as a program, and their MCP forms. It finds them in any `&&`, `;` or `|` step, `$(…)`, or `sh -c` script. Everything else passes: edits, git, `werkmeister feature stop`, `werkmeister budget status`, `docker ps`, and a commit message, `printf`, `sed` or heredoc that only mentions those names. `werkmeister feature up` passes too. It only asks admission again (exit 75 while there is no room), so it starts a queued feature once room frees, for example after `budget:` grows. The deny does not end the turn, so the session goes on with other work. Before it denies, the hook asks Docker whether the feature's containers already run; if they do, the queue entry is stale, and it removes `waiting.json` and lets the command through. When a grant starts the feature, the session is told `Capacity freed: … Continue where you left off.`: the workspaces pane sends that to the workspace's Desktop session, and keeps it for its next refresh when the send fails. A `--service` start's own wait holds nothing, since its poll is the session's own command. A paused workspace holds every tool and ends the turn.

**Which of its containers run while it waits.** A whole `up` that waits in the queue has none of its own running: a feature that already runs is never queued (it keeps running, and the command exits 75 for a rerun). A `feature up --service <svc>`, or a `pr gate` / `pr open` start, that has to wait in an autonomous workspace **stops** the feature's running containers first, so it holds no capacity while it waits. When it is admitted, compose starts that same set again together with the new service, and a container that was stopped before the wait stays stopped. A `docker exec` running in the set holds that stop for up to 5 minutes. In a person's workspace the containers keep running. If the wait gives up (exit 75), the set stays stopped and the next `werkmeister feature up` (or the gate's rerun) starts it. Stop is used rather than pause: a paused container keeps its memory, and the scheduler still counts a paused feature as running and busy, so pausing would free CPU but no queue room. Pause stays the person's ⏸ on the workspace card. The host-load waits (`with-temp-home`'s and the gate's retry) stop and pause nothing: they run inside the workspace's own container, and the command after them needs it.

**If compose gives up with a container left Created** (its 20-minute limit ran out under load, and the container was created but never started), `up` starts that container itself, warns `docker compose gave up with <name> left Created; started it directly`, and carries on. It doesn't when another of the feature's containers failed (exited non-zero or unhealthy), since compose holds its dependents back on purpose: then the compose failure stands. A container that still won't start fails the command, naming it and the `docker start <name>` that starts it by hand.

**If the containers fail to start**, the command refreshes the proxy routes, with or without `--service`, then exits with the error. A container of the workspace that you then start by hand is reachable on its URL. If the refresh fails too, or Caddy is stopped, a warning names `werkmeister infra proxy-reload`.

**If every slot is taken** (12 by default, `feature_slots.count`), the command exits with an error. Free a slot by running `werkmeister feature down` on another feature.

**`--service <name>`** starts only that one service, the way the PR gate starts it (one per call: a repeated `--service` is refused), and prints `Started <feature>-<name>`.

**Adding a service to a running feature.** To run another service locally, add it to the `services` field in the workspace's `.werkmeister/workspace.yml`, rerun `werkmeister workspace init` (this also adds the owning repo's worktree if it isn't there yet), then `werkmeister feature up`.

#### werkmeister feature down

Stop containers, release slot, update proxy (`infra <verb>` for shared infra)

`werkmeister feature down [feature]`

- `-v, --volumes`: Also remove Docker volumes (node_modules, caches)
- `--all-features`: Stop and clean up all active features (ignores \<feature> argument)

**What it does:**

1. Leaves any k8s intercepts the feature holds (best effort; teardown never waits on Telepresence)
2. Stops all Docker containers for the feature (`docker compose down --remove-orphans`)
3. Releases the slot back to the pool, and clears any pause or capacity wait, its queue entry included
4. Starts queued features that now fit in the freed budget
5. Regenerates the Caddyfile (removing this feature's routing rules) and reloads Caddy if running

The feature's generated files (`compose.yml`, `.env`, `.werkmeister/`) are left in place in its workspace — they're overwritten on the next `werkmeister feature up`.

By default, per-feature Docker volumes (node_modules, build caches) are preserved so the next `werkmeister feature up` is faster. Use `--volumes` to remove them for a full cleanup.

The command is safe to run even if the feature is already stopped — it will clean up any leftover state.

With `--all-features`, when the Docker engine can't be reached (the engine client fails to load, the socket is missing, or the daemon doesn't answer within 10 s), down prints `Can't reach the Docker engine: <cause>` and exits 1 rather than report no active features.

#### werkmeister feature restart

Restart containers (`infra <verb>` for shared infra)

`werkmeister feature restart [feature]`

Useful after making code changes that hot-reload doesn't pick up. If the feature doesn't have a slot, prints an error suggesting `werkmeister feature up` instead. A changed registry or `services.yaml` definition (e.g. a new `command:`) is not applied by restart, which keeps the existing `compose.yml`; run `werkmeister feature up <feature>` instead.

#### werkmeister feature pause

Freeze a workspace's running containers and hold its Claude session until resume

`werkmeister feature pause [feature]`

Freezes a workspace's running containers and holds its Claude session until `werkmeister feature resume`. Nothing is removed: the slot, the containers and their state stay as they are.

**Examples**

```bash
werkmeister feature pause my-feature
werkmeister feature resume my-feature
```

#### werkmeister feature resume

Thaw exactly the containers pause froze, release the session, and tell it to continue

`werkmeister feature resume [feature]`

Thaws exactly the containers `werkmeister feature pause` froze, releases the Claude session, and tells it to continue if the pause cut a turn short.

**Examples**

```bash
werkmeister feature resume my-feature
```

#### werkmeister feature services

List services and their endpoints for a feature

`werkmeister feature services <feature>`

Shows each service of a running feature with its source and endpoint:

```
=== Services for: my-feature ===

  Service                    Source    Endpoint                        Type           
  ──────────────────────────────────────────────────────────────────────────────────
  backend                    k8s      localhost:9052                  api
  frontend                   local    localhost:11101                 web
  search                     baseline  localhost:11102                 api

  local = running in Docker on this machine  |  baseline = services.yaml baseline_upstream  |  k8s = port-forwarded from k8s cluster
```

`Source` is `local` for a container running on this machine, `baseline` for the `baseline_upstream` named in `services.yaml`, `k8s` for a port-forward from the cluster, and `N/A` when the service has no endpoint (`(not configured)`). If the feature isn't running, the command says so and prints `werkmeister feature up <feature>` instead of failing.

#### werkmeister feature logs

Tail a feature's container logs

`werkmeister feature logs <feature> [service]`

On a terminal, streams logs in real time (equivalent to `docker compose logs -f --tail 100`); press `Ctrl+C` to stop. Without one (a pipe, a script, an agent's tool call), it prints the last 100 lines of each container and returns.

```bash
# All services
werkmeister feature logs my-feature

# Just frontend
werkmeister feature logs my-feature frontend
```

#### werkmeister feature drop

Stop a local service, fall back to k8s

`werkmeister feature drop <feature> <service>`

Removes the service from the feature's local stack. The service will now be served from k8s. Config files are regenerated and Caddy is reloaded.

If removing the last service, the feature's containers are fully stopped (though the slot remains allocated — use `werkmeister feature down` to release it).

```bash
werkmeister feature drop my-feature frontend
```

#### werkmeister feature test

Run Playwright tests against a feature's stack

`werkmeister feature test <feature> [extra...]`

- `--scaffold`: Don't run: write playwright.config.ts + \<feature>.spec.ts into the workspace (if missing) and install the pinned @playwright/test
- `-w, --workspace <path>`: --scaffold: workspace directory (default: from cwd)
- `--base-url <url>`: --scaffold: ingress URL to target (default: the first feature_router service)

**What it does:**

1. Looks for a `playwright.config.ts` (or `.js`/`.mjs`) in the workspace root, then in each repo worktree under it (`~/workspace/<feature>/<repo>/`). There is no fallback to the Werkmeister root.
2. If none is found, runs nothing and exits non-zero. The message lists each workspace service's test command and `validate:` guidance. Libraries, CLIs and extensions are validated that way, not with Playwright; see [Test commands and validation guidance](registry-fragments.md#test-commands-and-validation-guidance).
3. Otherwise sets `WERKMEISTER_FEATURE` and, when the feature has a slot, `WERKMEISTER_SLOT` for the Playwright process and runs `npx playwright test` from that directory with a 10-minute timeout

```bash
# Run all tests
werkmeister feature test my-feature

# Run specific test file
werkmeister feature test my-feature -- tests/homepage.spec.ts

# Run with headed browser
werkmeister feature test my-feature -- --headed
```

The feature doesn't need to have an active slot — if it doesn't, the command warns but proceeds with just the feature header routing.

**`--scaffold`** writes a starter `playwright.config.ts` and spec into the workspace and installs the pinned Playwright, without running anything. It refuses a feature name that already has a slot.

#### werkmeister feature open

Open a feature-tagged Chrome window with the X-Feature cookie set (no Playwright)

`werkmeister feature open [feature]`

- `--url <url>`: Full start URL (overrides --path). Default: the homepage of this workspace's first routed service.
- `--path <path>`: Path appended to the host of this workspace's first routed service (default: test_path from .werkmeister/workspace.yml, else TEST_PATH from .env, else '/').
- `--size <W,H>`: Window size WIDTH,HEIGHT (default: 1440,900).
- `--position <X,Y>`: Window position X,Y (default: staggered by feature name).

Launches an isolated Chrome window for a feature: it sets the `X-Feature` routing cookie and tags the window (title prefix and corner badge) so it is plainly that feature's window. It drives Chrome over the DevTools Protocol, without Playwright.

Routing only resolves while the feature is running (`werkmeister feature up`). Otherwise the cookie is set but traffic falls through to the k8s baseline.

**Examples**

```bash
werkmeister feature open my-feature
werkmeister feature open my-feature --path /settings
werkmeister feature open my-feature --size 1280,800 --position 0,0
```

#### werkmeister feature stop

Stop containers without removing them or releasing the slot

`werkmeister feature stop [feature]`

Stops a feature's containers without removing them or releasing its slot. A start of the feature still waiting for capacity leaves the queue too. Bring it back with `werkmeister feature restart` or `werkmeister feature up`. Use `infra` as the feature name to stop the shared infrastructure.

Two commands do this without a person: `werkmeister internal session-end` is the SessionEnd hook behind a workspace's `auto_stop`, and `werkmeister internal reap <minutes>` is one pass of the idle reaper over every workspace.

**Examples**

```bash
werkmeister feature stop my-feature
werkmeister infra stop
werkmeister internal reap 30
```

**See also**

`werkmeister feature down` also releases the slot; `werkmeister feature pause` freezes the containers instead.

#### werkmeister feature status

Show all features, services, resource usage

`werkmeister feature status`

- `-v, --verbose`: Show individual container details
- `--intercepts`: Show Telepresence intercept state only (per feature service; cheap — skips the container and k8s probes, after one Docker engine ping).
- `--json`: Output structured JSON (useful for agent-driven diagnosis)

Shows shared infrastructure, every active feature and the k8s port-forwards in one view.

**Output example:**

```
=== Werkmeister Status ===

  Infrastructure
  Service                    Status
  ────────────────────────────────────────
  caddy                      healthy
  k8s-forwards               healthy
  mcp-web-server             healthy

  Features
  Host load 1.8 2.1 2.0 (10 cores)  |  feature containers 14% CPU
  Slot  Feature                    Services                             Ports            Status
  ───────────────────────────────────────────────────────────────────────────────────────────────
     1  my-feature                 backend, frontend                    11100-11119      up (2/2)  12.3% CPU · 410 MiB · started 2 h ago by up
     3  other-feature              frontend                             11300-11319      partial (0/1)

  k8s Port-Forwards
  Service                    Ports              Health check                  Status
  ─────────────────────────────────────────────────────────────────────────────────────
  redis                      :9050 → :6379      (tcp)                         alive
  postgres                   :9051 → :5432      (tcp)                         alive
  backend                    :9052 → :80        /health                       alive
  frontend                   :9053 → :8080      /                             dead

  2 active feature(s), 10 slot(s) available  |  k8s: 3/4 alive

  To restart dead forwards: docker restart w9r-k8s-forwards
```

**Status indicators:**
- `up (N/M)` (green) — all containers running
- `partial (N/M)` (yellow) — some containers running
- `paused (0/M)` (cyan) — every container paused
- `down (0/M)` (red) — no containers running
- `no containers` (dim) — compose file exists but no containers found

When the Docker engine can't be reached (the engine client fails to load, the socket is missing, or the daemon doesn't answer within 10 s), status prints `Can't reach the Docker engine: <cause>` and exits 1 rather than show an empty view.

A feature's row ends with its CPU and memory and how long ago it started, when known. A container that keeps restarting adds a red `✗ <service> crash-looping (N restarts)` line under it; `--verbose` lists each container. Features waiting for a slot show as `Waiting for capacity: <feature> (#1)`.

**`werkmeister infra status`** shows only the k8s port-forwards (`feature status --k8s` is deprecated). Each forward is one row: the listen port on this machine mapped to the remote port, the health check (`(tcp)` or an HTTP path) and `alive`, `dead` or `unknown`:

```
=== k8s Port-Forward Status ===

  k8s Port-Forwards
  Service                    Ports              Health check                  Status
  ─────────────────────────────────────────────────────────────────────────────────────
  redis                      :9050 → :6379      (tcp)                         alive
  postgres                   :9051 → :5432      (tcp)                         alive
  backend                    :9052 → :80        /health                       alive
  frontend                   :9053 → :8080      /                             dead

  3/4 services alive

  To restart dead forwards: docker restart w9r-k8s-forwards
```

When the forwards container is not running, it says so instead of listing rows: `none: no repo that is on declares one`, `unknown: the registry can't be read`, `container w9r-k8s-forwards is down`, or `stopped — not needed by any running workspace`.

### Workspaces

#### werkmeister workspace prompt

Print the enclosing workspace's starting_prompt from workspace.yml

`werkmeister workspace prompt`

- `--start <dir>`: Directory to search up from (default: cwd)
- `--args`: Print the start_session arguments (title, model, prompt, background) as JSON instead

Prints the enclosing workspace's `starting_prompt`, for the starting-prompt skill.

**Exit codes**

1 when no `workspace.yml` is found walking up from `--start`; 2 when it has no `starting_prompt`.

#### werkmeister workspace new

Create a new workspace under $WERKMEISTER_WORKSPACES_ROOT (git worktrees on a \<user>/\<workspace> branch) and run init-workspace inside it.

`werkmeister workspace new [feature]`

- `--issue-id <ref>`: Issue ID in the project's issue tracker (see `werkmeister project list`). Its slug is prefixed to the workspace dir name; passed through to init-workspace.
- `--project <name>`: The project (projects: in ~/.werkmeister/config.yaml) whose tracker holds the issue. Default: the one whose scope holds --issue-id, else the default project.
- `-s, --services <list>`: Comma-separated services to run locally. Their owning repos are added as worktrees, and the list is passed through to init-workspace.
- `-r, --repos <list>`: Comma-separated repos to create worktrees for (union with the repos derived from --services). Interactive multi-select if neither --repos nor --services is given.
- `--labels <list>`: Comma-separated free-form tags for filtering workspaces in the dashboard search; passed through to init-workspace.
- `--group <keys>`: Comma-separated member issue keys of a grouped PR led by --issue-id (one PR, one commit per ticket); passed through to init-workspace.
- `-t, --task <title>`: Task title for the workspace AGENTS.md; passed through to init-workspace.
- `--test-path <path>`: URL path for feature testing; passed through to init-workspace.
- `--description <text>`: Free-form description for the AGENTS.md header; passed through to init-workspace.
- `--starting-prompt <text>`: First instruction for the agent; passed through to init-workspace.
- `--work-type <type>`: Kind of work: feature, bugfix, refactor, spike, incident, w9r-extension, or a type from a .werkmeister/workflows/ folder; selects the ICM stages and seeds the JIT first-phase handoff note (env: WERKMEISTER_WORK_TYPE; config: work_type).
- `--context-strategy <id>`: Context layer to generate: icm (staged folders; the supported strategy) or jit (experimental: skills, hooks, notes). (env: WERKMEISTER_CONTEXT_STRATEGY; config: context_strategy).
- `--harness <id>`: Agent harness that reads the workspace: claude, mcp, codex, opencode or cursor. All get AGENTS.md; claude adds a one-line CLAUDE.md import, .claude/ and hooks, the others .agents/skills. Also written: codex .codex/hooks.json and .codex/config.toml; opencode opencode.json and a hooks plugin; cursor .cursor/hooks.json and .cursor/mcp.json; mcp no hooks. (env: WERKMEISTER_HARNESS; config: harness).
- `--autonomous`: Run an icm workspace stage-to-PR with no human checks, and allow the Bash calls a headless session needs (env: WERKMEISTER_AUTONOMOUS; config: autonomous).
- `--model <tier|model>`: Model tier (small, mid, frontier, advanced_frontier) or an explicit model; blank = models.default_tier in ~/.werkmeister/config.yaml (frontier) (env: WERKMEISTER_MODEL; config: model).
- `--auto-stop`: Stop this workspace's feature containers when a Claude session in it ends and no other is open (a SessionEnd hook; env: WERKMEISTER_AUTO_STOP; config: auto_stop).
- `--browser-form`: Collect inputs through the Werkmeister-branded browser form (the same form the Desktop MCP App renders), pre-filled from every flag given, then create the workspace. Opens a localhost page in the default browser and blocks until submit/cancel.
- `--no-distill`: Store the issue but don't have a model rewrite it into description/starting_prompt.
- `--open`: With --browser-form: launch VS Code on the new workspace after creating.
- `--force`: Delete a \<user>/\<workspace> branch an earlier workspace of the same name left on origin, instead of aborting (that branch's work is gone; see the abort message for how to continue it instead).

Creates a new workspace under the workspaces root and initializes it. It resolves its inputs (flags, an existing `workspace.yml`, or the interactive wizard), creates the workspace folder as a git worktree of the workspace record repo (`overrides.workspace_repo`) on a `user/workspace` branch, writes `.werkmeister/workspace.yml`, and runs `werkmeister workspace init` inside it. The initial state is committed, not pushed.

**Examples**

```bash
werkmeister workspace new my-feature --issue-id SW-180 --services backend,frontend
werkmeister workspace new my-feature --context-strategy icm --work-type refactor
```

**See also**

`werkmeister workspace init` owns everything derived from `workspace.yml`; `werkmeister workspace close` ends a workspace.

#### werkmeister workspace list

List the workspaces under the workspaces root with their issue and labels

`werkmeister workspace list`

Lists the workspaces under the workspaces root with their issue and labels. The dashboard and the MCP server list workspaces the same way.

**Examples**

```bash
werkmeister workspace list
```

#### werkmeister workspace code

Open a workspace in VS Code

`werkmeister workspace code [feature]`

Opens a workspace in VS Code. The dashboard's `open-workspace` tool does the same lookup and launch.

**Examples**

```bash
werkmeister workspace code my-feature
```

#### werkmeister workspace serve

Serve a folder inside this workspace, or with --dashboard a seeded dashboard, on 127.0.0.1 for a browser check

`werkmeister workspace serve [dir]`

- `--dashboard`: Serve this workspace's werkmeister worktree's built dashboard from a seeded temp HOME, host side effects stubbed; a watchdog tears it down within seconds even if serve is SIGKILLed

Runs `python3 -I -u -m http.server 0 -b 127.0.0.1 -d <dir>` in the foreground: loopback only, a port the OS picks (the first line prints it). Refuses a `<dir>` whose real path is outside the workspace, is the workspace folder itself, or is in a dot-folder: those hold its daemon token and `.env` files. It resolves only `<dir>` itself, so a symlink inside it is still followed. The ICM stage contracts name it for a browser check of a static HTML page, since the Chrome tool refuses `file://`; each ICM run pre-approves it. Run it as a background job and stop it by its task ID.

With `--dashboard` (and no `<dir>`) it serves the workspace's werkmeister worktree's built dashboard, `apps/cli/dist/dashboard.js`, which needs no `node_modules`, for a dashboard browser check. It runs on 127.0.0.1 at a free port (the first line prints the URL) under a fresh temp HOME seeded with a workspace in each lifecycle state, two transcripts per workspace and a metrics event log. The seed is the worktree's own, `apps/cli/dist/dashboard-seed.js`, run in a throwaway container with no network, so a seed change on the branch shows in its check; the HOME, the containers and the network are deleted on exit. The dashboard gets no env from the caller. `docker`, `claude`, `codex`, `opencode`, `code`, `kubectl`, `gh`, `werkmeister`, `osascript`, `open` and `telepresence` are stubs that fail and log each call to `side-effects.log` in that HOME. `DOCKER_HOST` and the daemon address are dead, and `WERKMEISTER_FIXTURE=1` keeps it off Caddy, k8s forwards and the hosts file. `git` stays real, kept inside that HOME by `GIT_CEILING_DIRECTORIES`. The dashboard runs in a throwaway `node:22` container on an internal Docker network with no way out. Its only mounts are the worktree's `apps/cli/dist` (read-only) and the seeded HOME, it has no Docker socket, and a second container forwards only `127.0.0.1:<port>` to it. Both containers and the network are removed when the command stops. The stubs are defence in depth. Needs Docker; there is no host fallback. Build the worktree first (`pnpm turbo run build --filter=werkmeister` in its container).

**Examples**

```bash
werkmeister workspace serve stages
werkmeister workspace serve --dashboard
```

#### werkmeister workspace context

Print this workspace's context usage so far: each session's peak % of its window and its compactions

`werkmeister workspace context`

- `--json`: Print JSON

Prints how full each session's context window got in the workspace you are in: its peak tokens and peak %, when it compacted, what filled it, and its size at each stage's end. It is what `werkmeister workspace close` writes to `context.md`, read before close-out and written to no file, so the post-mortem can use it. It reads the workspace's Claude Code transcripts and runs `claude -p /context` once per model for the window size, which takes no model turn. When that read fails, the peak % shows as `—` and a note says why. `--json` prints the same as JSON.

Each session's "Starting context" splits its first turn into memory, other tools, skills and plugins, Claude Code's own instructions and project files, and lists the largest items. The total is measured. The parts are estimates from text length (characters / 3), so compare them between runs rather than reading them as exact. "Not recorded" is the total minus the estimates: the account memory text, which the transcript leaves out, and the estimate error. `--json` lists every skill, tool and instruction file under `startingContext`. The section holds names and sizes, never the text. When the transcript lacks the records or their format has changed, it says "breakdown unavailable" (`null` in the JSON).

**Examples**

```bash
werkmeister workspace context
werkmeister workspace context --json
```

#### werkmeister workspace init

Reconcile a workspace from .werkmeister/workspace.yml: create/remove repo worktrees to match the `repos`/`services` fields, then (re)generate AGENTS.md / CLAUDE.md / .env / compose.yml. Idempotent — edit workspace.yml and rerun. Inputs resolve as CLI flag > env (WERKMEISTER_*) > workspace.yml.

`werkmeister workspace init`

- `-t, --task <title>`: Task description / title (env: WERKMEISTER_TASK; config: task).
- `--feature <name>`: Feature name for workspace slot routing (config: feature).
- `--services <list>`: Comma-separated list of local services (env: WERKMEISTER_SERVICES; config: services). Their owning repos are added to the reconciled worktree set.
- `-r, --repos <list>`: Comma-separated repos to keep as git worktrees (union with the repos owning --services). Persisted to workspace.yml; the worktree set is reconciled to match on every run (env: WERKMEISTER_REPOS; config: repos).
- `--force`: When reconciling, delete repo worktrees dropped from workspace.yml even if they have uncommitted changes, and delete a \<user>/\<workspace> branch an earlier workspace left on origin instead of aborting (default: abort without changes).
- `--no-build`: Write compose.yml and the context files but skip the image build (`docker compose up --build --no-start`), so no docker call is made.
- `--issue-id <ref>`: Issue ID in the project's issue tracker (see `werkmeister project list`) (env: WERKMEISTER_ISSUE_ID; config: issue_id).
- `--project <name>`: The project (projects: in ~/.werkmeister/config.yaml) whose tracker holds the issue (env: WERKMEISTER_PROJECT; config: project).
- `--labels <list>`: Comma-separated free-form tags for filtering workspaces in the dashboard search (env: WERKMEISTER_LABELS; config: labels).
- `--group <keys>`: Comma-separated member issue keys of a grouped PR led by issue_id: one PR, one commit per ticket (env: WERKMEISTER_GROUP; config: group).
- `--test-path <path>`: URL path for feature testing (env: WERKMEISTER_TEST_PATH; config: test_path).
- `--description <text>`: Free-form description for the AGENTS.md header (env: WERKMEISTER_DESCRIPTION; config: description).
- `--starting-prompt <text>`: First instruction for the agent; persisted to .werkmeister/workspace.yml (env: WERKMEISTER_STARTING_PROMPT; config: starting_prompt).
- `--work-type <type>`: Kind of work: feature, bugfix, refactor, spike, incident, w9r-extension, or a type from a .werkmeister/workflows/ folder; selects the ICM stages and seeds the JIT first-phase handoff note (env: WERKMEISTER_WORK_TYPE; config: work_type).
- `--context-strategy <id>`: Context layer to generate: icm (staged folders; the supported strategy) or jit (experimental: skills, hooks, notes). (env: WERKMEISTER_CONTEXT_STRATEGY; config: context_strategy).
- `--harness <id>`: Agent harness that reads the workspace: claude, mcp, codex, opencode or cursor. All get AGENTS.md; claude adds a one-line CLAUDE.md import, .claude/ and hooks, the others .agents/skills. Also written: codex .codex/hooks.json and .codex/config.toml; opencode opencode.json and a hooks plugin; cursor .cursor/hooks.json and .cursor/mcp.json; mcp no hooks. (env: WERKMEISTER_HARNESS; config: harness).
- `--autonomous`: Run an icm workspace stage-to-PR with no human checks, and allow the Bash calls a headless session needs (env: WERKMEISTER_AUTONOMOUS; config: autonomous).
- `--model <tier|model>`: Model tier (small, mid, frontier, advanced_frontier) or an explicit model; blank = models.default_tier in ~/.werkmeister/config.yaml (frontier) (env: WERKMEISTER_MODEL; config: model).
- `--auto-stop`: Stop this workspace's feature containers when a Claude session in it ends and no other is open (a SessionEnd hook; env: WERKMEISTER_AUTO_STOP; config: auto_stop).
- `--config <path>`: Path to a YAML config file (JSONC/JSON also accepted). Defaults to \<workspace>/.werkmeister/workspace.yml; legacy workspace.yaml / workspace.jsonc / workspace.json are migrated on next write (env: WERKMEISTER_WORKSPACE_CONFIG).
- `--prune-context`: After a context_strategy change, delete the previous strategy's files that git tracks unmodified (anything else is kept and reported).
- `--refresh-issue`: Re-fetch the workspace's issue into .werkmeister/issue.md (BRIEF.md is not rewritten, except an untouched placeholder brief).

Reconciles a workspace from its `.werkmeister/workspace.yml` and regenerates its context files. It adds a git worktree for each repo the config needs (its `repos` plus the repos owning its `services`) and removes worktrees for repos it dropped; a dirty worktree stops the run unless `--force`. Then it writes AGENTS.md (for `harness: claude` also a one-line CLAUDE.md that imports it), `.env`, `compose.yml`, the `.claude/` skills and agents, `.mcp.json`, `.devcontainer/devcontainer.json` (harness: claude only) and `.werkmeister/*`.

It is idempotent: edit `workspace.yml` and rerun. It never prompts, and refuses to run in a bare folder; create a workspace with `werkmeister workspace new`.

**Examples**

```bash
werkmeister workspace init
werkmeister workspace init --services backend,frontend
werkmeister workspace init --refresh-issue
werkmeister workspace init --no-build
```

#### werkmeister workspace close

End a workspace after every PR shipped: close the issue, write closeout.md, remove the workspace, delete merged branches. Refuses without postmortem.md (run the post-mortem first) unless --skip-postmortem gives a reason

`werkmeister workspace close [name]`

- `-y, --yes`: Skip the confirmation prompt
- `--skip-postmortem <reason>`: Close out without a post-mortem; the reason goes in closeout.md
- `--no-pr <reason>`: Close out as done although there are no PR files: the work changed no repo (clean worktrees, no commits ahead). Needs postmortem.md; the reason goes in closeout.md and on the issue

The one way to end a workspace that shipped. First the post-mortem: it refuses without `postmortem.md` unless `--skip-postmortem` gives a reason. After every PR shipped, it closes the issue, writes `closeout.md`, removes the workspace and deletes merged branches. When the work changed no repo, so there are no PR files, `--no-pr "<reason>"` closes it as done instead. That needs `postmortem.md`, clean code worktrees and no commits ahead of their base. The reason goes in `closeout.md` and on the issue. To end a workspace without shipping, use `werkmeister workspace abandon "<reason>"`. It lists terminal Claude sessions still open in the workspace.

The full process is in [docs/workspace-lifecycle.md](workspace-lifecycle.md).

**Examples**

```bash
werkmeister workspace close
werkmeister workspace close --no-pr "the fix lives in ~/.claude, outside every repo"
```

#### werkmeister workspace abandon

End a workspace without shipping: record the reason in closeout.md and the PR files, move the issue to Done with the reason, push every branch and keep them, remove the workspace

`werkmeister workspace abandon <reason> [name]`

- `-y, --yes`: Skip the confirmation prompt
- `--skip-postmortem <reason>`: Close out without a post-mortem; the reason goes in closeout.md
- `--keep-open`: Put the issue back as To Do instead of Done (park it, retry later)

Ends a workspace whose work won't ship: superseded, out of scope, or stopped. Like `werkmeister workspace close`, it refuses without `postmortem.md` unless `--skip-postmortem` gives a reason. Then it records the reason in `closeout.md` and the PR files, pushes every code branch that has commits of its own and keeps it, and removes the workspace. On the issue it posts `Abandoned, not shipped: <reason>`, plus the branch that holds `postmortem.md` when there is one, and moves it to the `abandoned` status (on Jira Done by default; on GitHub closed as not planned; see [Issue status](workspace-lifecycle.md#issue-status)). With `--keep-open` the issue goes back to To Do (GitHub: left open, with its `status:` labels removed) instead, for work parked to retry later. Use `werkmeister workspace close` instead once every PR has shipped, or with `--no-pr` when the work changed no repo. It lists terminal Claude sessions still open in the workspace.

The full process is in [docs/workspace-lifecycle.md](workspace-lifecycle.md).

**Examples**

```bash
werkmeister workspace abandon "superseded by SW-200"
werkmeister workspace abandon "superseded by SW-200" my-feature
werkmeister workspace abandon "blocked on SW-210; retry after it ships" --keep-open
```

### PRs and issues

#### werkmeister pr

Open and track this workspace's PRs from its PR files (docs/workspace-lifecycle.md)

`werkmeister pr [command]`

Opens PRs from a workspace and tracks them to a release. `<worktree path>` is `code/<worktree>`; in workspaces created before the `code/` folder, `<worktree>`. Each action:

- `gate` runs the pre-PR gate for each PR file and changes nothing. A branch not yet pushed that is behind its base but would rebase with no conflict passes the base row with a note. The exception is when both sides changed a generated file `open` can't regenerate. `open` does the rebase and reruns the tests.
- `gate --tests` runs only the gate's lint and test rows, in the workspace container, on each worktree's uncommitted tree (committed, staged, unstaged and untracked changes since its base). It needs no PR file and skips the PR-file, clean, baseline and release rows, except the exercise and review table checks, which it runs when exercise.md or review.md exists, so a malformed table fails before the PR file is approved. When one fails, the gate stops before the lint and test rows, as `pr gate` does. It starts a container when none is running and stops it after. The implement stage runs it, so a failure that only happens with the container's env shows up before `pr open`.
- `open` gates, pushes and opens a PR for each PR file at `status: approved`, and records its URL. If the branch isn't pushed yet and is behind its base, `open` rebases it onto `origin/<base>` first when that applies with no conflict, says so in the base row, and tests the result. A conflict aborts the rebase and fails the base row. When both sides changed a file `.gitattributes` marks `linguist-generated`, `open` then runs the repo's registry `regenerate:` as `rebase` does, once, and amends any diff into the commit that last touched the file. A lockfile, no `regenerate:` or a failed run fails the base row, naming the file. A gate that ran the lint and test rows and passed (`gate --tests`, `gate`, or an earlier `open`) writes `.werkmeister/logs/gate-pass-<worktree>.json`, unless the files changed while it ran. Its key is the git tree of the files it tested, uncommitted and untracked ones included, the `origin/<base>` sha and the lint and test commands. When all three still match, `open` reuses it, so committing the tested files costs no rerun: its tests row says so, and it runs only the PR-file, base, clean, revert and release rows. A failed `gh pr create` keeps the record, so a retry goes straight to the create. A changed file, a base move or a changed command reruns the full gate, and so does deleting the file. A failing gate deletes it.
- `push` force-pushes each open PR's branch after a rewrite (rule 5's fix), with `--force-with-lease=<branch>:<sha>`. After a conflict `<sha>` is the PR file's `conflict_head:`, the PR head `pr watch`'s conflict wake saw (never `origin/<branch>` as fetched, which a fetch moves onto a reviewer's commit), and after the push it records the pushed head there. With no `conflict_head:` (a CI fix folded in with `pr autosquash`, a `pr rebase`), `<sha>` is origin's head as `pr push` reads it. The branch must then hold the same commits since `origin/<base>` as `<sha>`, by subject and in order, each kept or modified: a rewrite that drops or adds one is refused. It pushes nothing for a PR unless every one of these holds. The PR file names one of the workspace's own worktrees: a worktree of a repo under the repos root. No git runs before this check, and a standalone clone, whose git config sits in the workspace, is refused. The branch is the workspace's own (`<user>/<workspace>`, or a `pr new` follow-up once that PR settled) and checked out. The worktree is clean, and the branch holds no merge commit from its base. Origin's branch is still the `conflict_head:` when there is one. The local branch once held the lease (its reflog), so a commit someone else pushed is never dropped. After a push it fetches the base and lists its new commits in the packages the branch changes or those they depend on, since CI tests the PR merged with them; when it can't tell, it says so. ICM workspaces pre-approve it.
- `autosquash` folds each `fixup!` (or `squash!`/`amend!`) commit into the commit it names, in each of the workspace's own worktrees or the one named. It runs `git rebase --autosquash` onto the merge-base with `origin/<base>`, with a no-op editor and hooks off, and prints the commits left. It refuses, rewriting nothing in that worktree, unless the worktree is one of the workspace's own, has the workspace's `<user>/<workspace>` branch checked out, is clean, and holds no merge commit from its base. A pushed branch folds too, and the line names `werkmeister pr push` next; it makes no network call. It never moves another branch (`--no-update-refs`). A rebase that stops is aborted, and a changed tree or a `fixup!` left over fails it. ICM workspaces pre-approve it.
- `rebase` rebases each of the workspace's own worktrees, or the one named, onto its local `origin/<base>` (run `git -C <worktree path> fetch origin <base>` first; it makes no network call). When the branch changes a file `.gitattributes` marks `linguist-generated`, it runs the repo's `regenerate:` from the machine registry at each rebased commit. It runs it in a throwaway container (`docker run --rm`) of that service's image under `with-temp-home --clean-home`. It amends the result into the commit, so no commit keeps a stale line-merged snapshot. That step builds and runs the branch's own code with HOME set to a fresh temporary folder, so werkmeister code finds no werkmeister home through HOME, and a run that writes one there fails the rebase. That container mounts only the rebase's copy of the worktree at `/app` and the feature's own volumes (its `node_modules` and pnpm tools), with only `PATH` and `COREPACK_*` from the service's env. It gets no `~/.werkmeister`, no Docker socket, and not the pnpm store or turbo cache that other workspaces share. The service's own container must be running with its `/app` on this worktree. The step still runs the branch's code, with network access, so no mode pre-approves `pr rebase`: each run asks. It refuses unless the worktree is one of the workspace's own, has the workspace's `<user>/<workspace>` branch checked out and is clean. Hooks are off and it never moves another branch (`--no-update-refs`). The rebase runs in a temporary copy, and the branch moves only when the worktree is still as it was. An edit or commit you make meanwhile is kept, the result is dropped and the command fails, so commit and rerun. A rebase that stops is aborted, leaving the branch as it was, and the conflicting files are named, with the steps to finish by hand. A pushed branch then needs `werkmeister pr push`.
- `gate --detach` and `open --detach` start the run outside this session, follow its log and return its exit code. Claude Code stops background jobs when the machine runs low on memory; a detached run goes on, and the same command given again follows it instead of starting a second one. The first lines print its pid and its log, `.werkmeister/logs/detached-<command>.log`. `kill <pid>` stops the run, and its test row in the container with it; stopping the command does not. A detached run waits longer for room in the budget (4 hours in all). If it still ends `retry later`, its last lines name the rows it did not test, and the workspace's open session is told. An agent that leaves `--detach` out gets a one-line reminder first.
- `gate` and `open` first check that Docker answers, except `gate --revert-only`, which doesn't use it. After 5 seconds without a reply they say so and keep trying for 2 minutes, then exit 75 without starting anything: restart Docker and rerun. A restart stops every workspace's containers.
- `gate` (with or without `--tests`) and `open` check that the branch can be pushed, with `git push --dry-run`, which writes nothing. When the branch changes a GitHub workflow file, they also check that the `gh` login has the `workflow` scope GitHub asks for. With `--tests` the check runs on a worktree with changes, for the PR file's `branch:` or else the checked-out branch; when it fails, lint and the tests still run and their pass is still recorded.
- `gate` and `open` check free memory once, before they start a container or run a row. Under `budget.free_memory` percent available (default 15), they add a `memory` row, read `retry later (low memory)` and exit 75 without starting anything. The reason: Claude Code stops an idle background gate when the Mac runs low.
- `gate` and `open` don't wait on host load before their checks: the 1-minute load counts the gate's own install and test rows, and the services the gate starts are already admitted against the budget. On macOS a test row first waits up to 10 min while the Mac's own load is over `budget.host_load_mac`. Its container was admitted earlier, and the Docker VM's load stays low while the Mac stalls. Still over, the row is not run and the gate exits 75. A red test row that ends with the Mac over that limit ends with `failed under Mac load N (over L, budget.host_load_mac): rerun` and the gate exits 75, whatever failed. One gate run per PR file gets that rerun: until a gate of it passes, a later run's such row stays red, with `not rerun, this PR file had its Mac-load rerun`. `--no-wait` is still accepted and does nothing. With tests, a gate can run past a 10-minute tool call: run `pr open`, and `pr gate` or `pr gate --tests`, as a background job with its log, as rule 3 of `_shared/pr-rules.md` shows. `.werkmeister/bin/with-temp-home` runs a shorter wait (up to 90 s) before its command and exits 75 without running it if load is still over (`WERKMEISTER_NO_WAIT=1` skips it). The services a gate starts wait for room in the budget up to 30 minutes in all, keeping their place in the queue, then fail with `NO_CAPACITY`. With `--detach` that is 4 hours, or 30 minutes beside containers of the feature a person had up. A gate that exits 75 keeps the lint and test rows that passed: the next run on the same files, base and commands skips them, naming the run they passed in. Without `--tests` it still tests this workspace's api and web services, whose baseline rows need them up. A holder waiting on a person gives up its room to them: at once, or after its question is 5 minutes old while a `docker exec` runs in it; its live gate keeps it until the gate ends. They fail at once when only paused holders waiting on a person could make room, naming each and the step that frees it (answer its question, or stop it from the pane). One that costs more CPUs or memory than the whole budget fails at once with `NEVER_FITS`, naming its cost and the budget for the first resource over, as does `feature up`. A start that runs a setup service (the install) first waits up to 90 s while the host load is over `budget.host_load` or free memory is under `budget.free_memory`, then fails with `HOST_LOAD`. `WERKMEISTER_NO_WAIT=1` skips that wait, `--no-wait` does not. On macOS and Windows the load is the Docker VM's. A failed check ends with the host load. A test row killed with exit 137, or whose only error is vitest's worker RPC timeout (`Timeout calling "onTaskUpdate"`, a worker blocked past vitest's fixed 60 s), is run once more, after the same host-load wait `with-temp-home` runs. The row says it was retried, and fails only if the retry fails too. Killed with 137 both times, it reads `killed twice (exit 137), probably out of memory` and the gate exits 1: raise the container's memory limit, since a rerun is killed again. Killed with 137 once, its container then down for the retry with no stop werkmeister recorded, it reads `killed (exit 137)`, probably out of memory, and the gate exits 1 too. When werkmeister stopped the container (`feature stop` and the session's auto-stop included), the row asks for a rerun and the gate exits 75. A red test row whose only failures are timeouts (that RPC timeout, or a test that timed out), ending with host load over `budget.host_load`, ends with `failed under host load N (over L): rerun` and the gate exits 75.
- A base that moved only by version bumps (a changesets release: CHANGELOG.md files, deleted `.changeset` files, `version` lines in package.json) doesn't make `open` rerun the lint and test rows of a recorded pass. The branch's files must differ from the tested ones by exactly those bumps.
- `gate` (with or without `--tests`) and `open` first save each code worktree's uncommitted changes, untracked files included, to `refs/werkmeister/wip/<workspace>/<time>` in its source repo, without touching the worktree or its index, and print the ref in a `snapshot` row. Restore with `git checkout <ref> -- .` while on the commit it was taken from, or `git cherry-pick --no-commit <ref>` after `open` rebased the branch. A clean worktree, or one unchanged since the last snapshot, writes nothing. The last 5 per workspace are kept; `workspace close` and `abandon` delete them. A failed snapshot only says so in the row.
- `thread [repo] <thread>` acts on one review thread of the workspace's open PR, by the `PRRT_…` id `pr watch`'s wake message lists. `--fixed <sha>` replies `Fixed in <sha>.` and resolves it, refusing a commit that is not on the PR head. `--declined "<reason>"` replies with the reason and resolves it. `--outdated "<note>"` first re-checks that GitHub marks the thread outdated and the line it pointed at is gone from that file at the PR head, refusing otherwise, then replies and resolves. `--ask "<question>"` replies with the question, leaves the thread open, and lists it in the PR file's `review_asks:`, which `/check-in` shows. It refuses a thread that is not on that PR. The repo's `main` ruleset requires every thread resolved before the merge queue takes a PR. Resolving needs the `repo` scope on a classic `gh` token (`gh auth refresh -s repo`), or Pull requests: Read and write on a fine-grained one. ICM workspaces pre-approve it.
- `hold [repo] "<what you are fixing>"` shows that the workspace's open PR is not ready to merge. It makes the PR a draft, takes it out of the merge queue, comments the reason, and reads the PR back; it exits 1 when the PR could still merge. `push` marks the PR ready again after it pushes, and `hold [repo] --done` does so after a plain `git push` or when nothing changed. Neither puts it back in the merge queue: that is the person's act. A PR with a `hold:` in its PR file, or one the person made a draft, stays a draft. It refuses a PR that is not on the workspace's own branch. ICM workspaces pre-approve it.
- `status` records merged, shipped or closed from GitHub and the repo's release tags, and names each open PR's unresolved review threads (`<n> unresolved review threads: <links>`). It says `CI never started on <head>`, with the commands that push a new head, when GitHub has no workflow run, check or status 5 minutes after the push and a workflow in the repo runs on every PR to that base.
- Each `gate` test row also counts the test rows other workspaces' gates are running. It waits while available memory less their containers' compose memory limits and its own would fall under `budget.free_memory`. After 10 min it reads `not run: … rerun` and the gate exits 75. A running row holds its limit in `~/.werkmeister/gate-rows/` until it ends; a file a killed gate left stops counting after 3 min. `budget.free_memory: 0` turns it off.
- When the services a gate starts don't fit the budget together, their rows run in turns: the gate stops the containers it started, never one that was up before it, and starts the next service. Such a `pr gate` leaves none of them up for `pr open`. A service that can't fit beside the feature's own containers fails its start row at once (exit 1, not 75: a rerun ends the same way). Give the Docker VM more memory, stop what runs with `werkmeister feature stop`, or name the service in `skip_tests` with a reason.
- `adopt` records a PR opened outside the workspace.
- `watch` resumes each opening session once its PR merges, ships or closes; `--install` schedules it.
- `new` starts a follow-up PR file and branch for a worktree whose PRs have merged.
- `rebase --autosquash` folds each `fixup!` commit onto the merge-base as `autosquash` does, with its refusals, and runs the repo's registry `regenerate:` at each commit as `rebase` does. Use it when `autosquash` refuses because the fold changes a `linguist-generated` file and a service of the repo has a `regenerate:`: that step runs the branch's own build, which the pre-approved `autosquash` never runs, and `rebase` asks before each run. An empty fixup (`git commit --fixup HEAD --allow-empty`) makes it regenerate even when the branch no longer changes a generated file, as after a conflict resolved with the base's copy.

Inside a workspace, `gh pr create` (and so `/create-pr`) is blocked by a PreToolUse hook; `werkmeister pr open` is the way to open a PR. The full process (PR files, the gate, ship detection, the PR guard) is in [docs/workspace-lifecycle.md](workspace-lifecycle.md).

**Examples**

```bash
werkmeister pr gate
werkmeister pr gate --tests --detach
werkmeister pr open --detach
werkmeister pr status --json
```

**See also**

`werkmeister workspace close` ends the workspace once its PRs have shipped.

#### werkmeister pr gate

Run the pre-PR gate

`werkmeister pr gate [repo]`

- `--tests`: Only the lint and test rows, on the uncommitted tree, before a PR file exists
- `--revert-only`: Only the revert-alone row: reverts each commit alone in a throwaway worktree
- `--detach`: Run outside this session and follow the log: the run survives this command being stopped, and the same command follows it again
- `--json`: Print the result as JSON

#### werkmeister pr open

Gate, push and open each approved PR file

`werkmeister pr open [repo]`

- `--detach`: Run outside this session and follow the log: the run survives this command being stopped, and the same command follows it again
- `--json`: Print the result as JSON

#### werkmeister pr push

Force-push an open PR's rebased branch with a lease (rule 5); refuses anything but this workspace's own clean branch

`werkmeister pr push [repo]`

- `--json`: Print the result as JSON

#### werkmeister pr autosquash

Fold each fixup! commit into its ticket's commit on this workspace's own clean branch

`werkmeister pr autosquash [repo]`

- `--json`: Print the result as JSON

#### werkmeister pr rebase

Rebase this workspace's own clean branch onto origin/\<base>, regenerating generated files at each commit

`werkmeister pr rebase [repo]`

- `--autosquash`: Fold each fixup! commit onto the merge-base as pr autosquash does, regenerating at each commit
- `--json`: Print the result as JSON

#### werkmeister pr thread

Reply to a review thread on this workspace's open PR and resolve it, or leave it open for the person

`werkmeister pr thread [repo] [thread]`

- `--fixed <sha>`: Reply with the pushed commit that fixed it, then resolve
- `--declined <reason>`: Reply why it stays as is (false positive, out of scope), then resolve
- `--outdated <note>`: Outdated and its line is gone: re-check that, reply, then resolve
- `--ask <question>`: Reply with a question for the person and leave it open for /check-in
- `--json`: Print the result as JSON

#### werkmeister pr hold

Show that this workspace's open PR is not ready to merge while you fix something, or lift that

`werkmeister pr hold [repo] [reason]`

- `--done`: Lift the hold: mark the PR ready to merge again (pr push does it too)
- `--json`: Print the result as JSON

#### werkmeister pr status

Record merged, shipped or closed for each PR file

`werkmeister pr status [repo]`

- `--json`: Print the result as JSON

#### werkmeister pr adopt

Record a PR opened outside the workspace

`werkmeister pr adopt [pr] [repo]`

- `--no-pr <reason>`: No PR — the fix is already on base
- `--json`: Print the result as JSON

#### werkmeister pr watch

Resume each opening session once its PR merges, ships or closes (any workspace)

`werkmeister pr watch`

- `--install`: Install a schedule (launchd on macOS, else crontab) that runs `pr watch` every 10 minutes
- `--uninstall`: Remove that schedule
- `--json`: Print the result as JSON

#### werkmeister pr new

Start a follow-up PR file and branch for a worktree whose PRs have merged

`werkmeister pr new [worktree]`

- `--slug <slug>`: The follow-up's name, in its PR file and branch
- `--json`: Print the result as JSON

#### werkmeister issue

Read, update or file an issue in a project's issue tracker (see `werkmeister project list`)

`werkmeister issue [command]`

Reads or updates one issue in this machine's tracker (`werkmeister machine setup` picks it).

- `view` prints the issue's briefing, its Jira attachments listed by name, size and type; `--json` prints it as JSON. `--attachments <dir>` also saves each attachment into `<dir>` (created if missing) under its own file name, prefixed with its id when that name is taken; it fails on GitHub, whose files are links in the body.
- `update` moves its status and/or adds a comment; at least one is required.
- `create` files a new issue and prints its URL. `--project` takes a Jira key or a project's name, which files under its key. A key is filed on the site of the project that holds it: the workspace's own project first, then a specific key beats a project with no key, which beats the default. A key two projects hold is an error naming them: pass `--project <name>`. `--relates <key>` (repeatable) then links it "relates to" each key and prints each link; every key's format is checked (exactly one key per value, no comma lists; not that it exists) before the issue is filed. Only trackers with an API path (Jira); file GitHub issues with `gh issue create`.

  It then places the issue. The component is `--component`, else the one whose paths cover the files the body names. On a project with a `board:` it ranks just below the issues it relates to, else at the bottom of its priority; `--blocks <key>` links it and ranks it above that issue, `--blocked-by <key>` below it. It joins an open group with the same component, work type and named function, unless `--no-group`. A body that says "Depends on KEY" needs `--blocked-by KEY`, or nothing is filed. After filing, a placement step that fails is a warning, exit 0. An issue filed in a `known_issues` project is not placed: it gets no component, rank or group.
- `start` moves the workspace's issue to in progress, forward only, then fetches each code worktree's base: a branch with no commits of its own is fast-forwarded, any other gets an `N commits behind <base>` line. It exits 0 when the tracker refuses or a fetch fails, so a stage never fails on it. `start <ref>` starts that issue instead; `start <ref> --attach` first records it as the workspace's issue in `.werkmeister/workspace.yml`, without rerunning `workspace init` or touching `stages/`. With no ref and no workspace issue it warns. In an autonomous workspace only the bare `start` is pre-approved.
- `ready` lists a project's open work in priority order: its board's ready column, else the open issues.
- `search <terms...>` lists a project's open issues whose text matches the words (Jira `text ~`, GitHub's issue search). A post-mortem uses it to find an open ticket for the same change. It then comments on that ticket or files with `--relates` to it, instead of filing a parallel one. When the project sets `known_issues`, its known issues that match follow, closed ones included; stderr says which project was searched, or that none is set. In Jira, `'word OR word'` matches either word.

Inside a workspace the issue reference can be left out: it is read from `.werkmeister/workspace.yml`.

**Examples**

```bash
werkmeister issue view
werkmeister issue view SW-961 --attachments .werkmeister/attachments
werkmeister issue update --status "In Review" --comment "PR opened"
werkmeister issue create --project SW --type bug --title "Short summary" --body-file body.md
werkmeister issue create --project SW --type task --title "Follow-up" --body-file body.md --relates SW-292 --relates SW-263
werkmeister issue create --project SW --type bug --title "Short summary" --body-file body.md --component gate --blocked-by SW-292
werkmeister issue start SW-1071 --attach
werkmeister issue ready --json
werkmeister issue search record branch plain folder
```

#### werkmeister issue view

Print the issue

`werkmeister issue view [ref]`

- `--json`: Print JSON
- `--attachments <dir>`: Also save the issue's attachments (Jira) into \<dir>, created if missing

#### werkmeister issue update

Change the issue's status and/or add a comment

`werkmeister issue update [ref]`

- `--status <name>`: Move the issue to this status
- `--comment <text>`: Add this comment

#### werkmeister issue create

File a new issue and print its URL (Jira)

`werkmeister issue create`

- `--project <key>`: The Jira project key to file in
- `--type <type>`: bug, feature or task (mapped to the tracker's issue type)
- `--title <text>`: The issue's summary
- `--body-file <path>`: The issue's description, from a file (- for stdin, except in an autonomous workspace)
- `--relates <issue>`: Link the new issue 'relates to' this one (repeatable)
- `--component <name>`: The component to set; default: the one whose paths hold the files the body names
- `--blocks <issue>`: The new issue blocks this one: link it and rank it above (repeatable)
- `--blocked-by <issue>`: This issue blocks the new one: link it and rank the new one below (repeatable)
- `--no-group`: Don't add the new issue to an open group

#### werkmeister issue start

Move the workspace's issue (or \<ref>) to in progress and fast-forward its worktrees

`werkmeister issue start [ref]`

- `--attach`: Record \<ref> as the workspace's issue in .werkmeister/workspace.yml (no init rerun, stages/ untouched)

#### werkmeister issue ready

List a project's open work in priority order. The project is --project, else the workspace's, else its issue's Jira key, else the default or only one. With next_wave.machine in config.yaml, leaves out work labelled for another machine

`werkmeister issue ready`

- `--project <key>`: A project from projects: in config.yaml, or a Jira project key
- `--json`: Print JSON

#### werkmeister issue search

List a project's open issues that match the words, to comment on or relate one before filing. The project is chosen as for ready: inside a workspace with no projects: entry, its issue's Jira key

`werkmeister issue search <terms...>`

- `--project <key>`: A project from projects: in config.yaml, or a Jira project key
- `--json`: Print JSON

#### werkmeister issue assign

Assign issues to you; one held by someone else is reported and left alone

`werkmeister issue assign <refs...>`

- `--to <who>`: Who to assign to: me (the default, and the only value)
- `--json`: Print JSON

#### werkmeister project

The projects in config.yaml: each names an issue tracker (Jira site or GitHub), its scope and board

`werkmeister project [command]`

Manages the projects under `projects:` in `~/.werkmeister/config.yaml`. Each project names an issue tracker: a Jira site (with an account email and, optionally, one project key) or GitHub (an org and/or repos), plus an optional board. Every workspace records its project.

- `list` shows each project's tracker, site or org, key or repos, board, and which is the default; `--json` prints `[{ name, tracker, site?, email?, key?, org?, repos?, board?, default }]`.
- `add` asks for whatever its flags leave out; with no `--jira-site`, `--github-org` or `--repo` it walks through the whole flow. For a Jira project it then lists the project's boards (`GET /rest/agile/1.0/board`) to pick one, and that board's columns to pick the one that means ready to start. If Jira can't list them it asks for the board id and column instead. A site the `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN` variables point at uses them and asks no token. A Jira site with no API token yet asks for one (hidden), signs in with it (`GET /rest/api/3/myself`) and saves nothing if Jira refuses; the token goes to `secrets.env` as `JIRA_API_TOKEN_<SITE>`. A site that already has a token offers its email and skips the token question. The first project becomes the default; `--default` moves it. `add <name>` of an existing Jira project whose site has no token asks for the token only, checks it the same way and changes nothing in config.yaml; any other existing name is refused. After adding a project it prints what `werkmeister machine config --check` reports; the project stays saved either way.
- `add` also completes the projects your organization shares in `<standards_dir>/.werkmeister/projects.yaml`. With no name it offers the ones you haven't completed; `add <name>` of one asks only for what is missing (on Jira, your email, and the token when the site has none). Flags override its shared fields. Only what differs from the shared entry is written to config.yaml.
- `remove` refuses while a workspace records the project, and names those workspaces. A site's token stays in `secrets.env`. On a shared project it removes only your own settings.
- `default` makes a project the default.
- `env` prints `export` lines for a Jira project's `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN`, single-quoted, for scripts and `curl`; it fails for a GitHub project. It prints the token: use it only inside `eval "$(…)"`, and never run it bare in an agent session, where the token would land in the transcript.

**Examples**

```bash
werkmeister project add
werkmeister project add acme --jira-site acme.atlassian.net --email me@acme.com --key AC
werkmeister project add web --github-org acme --repo acme/web --board-id 7 --ready Ready --default
werkmeister project list --json
eval "$(werkmeister project env acme)"
werkmeister project remove web
```

#### werkmeister project list

List the projects: tracker, site or org, key or repos, board, default

`werkmeister project list`

- `--json`: Print JSON

#### werkmeister project add

Add a project, asking for what the flags leave out; a Jira site's token is asked once and checked before saving

`werkmeister project add [name]`

- `--jira-site <site>`: Jira: the site, e.g. acme.atlassian.net
- `--email <email>`: Jira: the account email the API token belongs to
- `--key <KEY>`: Jira: the project key (leave out for the whole site)
- `--github-org <org>`: GitHub: the org (owner) whose issues it holds
- `--repo <owner/repo>`: GitHub: a repo whose issues it holds (repeatable)
- `--board-id <id>`: The board to read ready work from
- `--ready <column>`: The board column that means ready to start
- `--default`: Make it the default project

#### werkmeister project remove

Remove a project; refused while a workspace uses it

`werkmeister project remove <name>`

#### werkmeister project default

Make a project the default

`werkmeister project default <name>`

#### werkmeister project env

Print a Jira project's JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN as exports; only inside eval "$(…)", never bare in an agent session

`werkmeister project env <name>`

### Services and infra

#### werkmeister infra intercept

Route header-scoped k8s dev traffic to a local service (Telepresence OSS).

`werkmeister infra intercept [feature]`

- `-s, --service <name>`: Local service to intercept (must be in the workspace's SERVICES and running via `werkmeister feature up`).
- `--leave`: End the intercept for -s (or all of this feature's intercepts without -s).
- `--status`: Show telepresence connection and intercept status.
- `--docker-daemon`: Run the telepresence daemon in a container (connect --docker) — avoids the host TUN device, its sudo prompt, and VPN routing conflicts. In exchange the host loses cluster DNS: nothing on your laptop resolves \<svc>.\<ns> while connected this way.
- `--workspace <path>`: Explicit workspace path (default: resolve from the feature name).

Only requests carrying `x-feature: <feature>` are rerouted; teammates and baseline dev
traffic reach the cluster workload untouched. The intercept target is the container
`werkmeister feature up` already published on the feature's slot port, so hot reload keeps working.

**Two daemon modes.** Telepresence has to get cluster traffic onto your laptop, and there
are two places its daemon can live. [docs/topology.md](topology.md) draws the whole picture,
including what changes when the cluster is a managed one in the cloud.

| | host mode (default) | `--docker-daemon` |
|---|---|---|
| Asks for your password | **Yes** — root creates a TUN device, writes `/etc/resolver/*`, adds routes | **No** |
| Cluster DNS on the host (`backend.default` resolves in your shell) | Yes | **No** |
| VPN routing conflicts | Possible — both want the routing table | Avoided |
| Requires a working Docker | Only for your services | Yes, for the daemon too |

The password prompt is telepresence's own `sudo`, not Werkmeister's. It comes once per root
daemon lifetime — until `telepresence quit -s` or a reboot — not once per intercept.

Pick host mode when you want to `curl backend.default` or point host-side tooling at cluster
names. Pick `--docker-daemon` when the password prompt or a VPN is in your way, and accept
that cluster names resolve nowhere on the host while it is connected. Traffic flowing
cluster → laptop, which is what an intercept is for, behaves identically in both.

Switching modes means dropping the current daemon first:

```bash
telepresence quit -s
werkmeister infra intercept my-feature -s backend --docker-daemon
```

**On OrbStack** (the default `k8s_context`), docker mode works with no extra configuration.
Two details, both verified live rather than assumed:

- The kubeconfig points at `https://127.0.0.1:26443`, which inside a container would be the
  container itself. Telepresence ≥ 2.31 rewrites it to `host.docker.internal` on its own,
  and OrbStack's API certificate already covers that name — so `connect --docker` needs no
  `--server` override.
- The intercept does need `--address host.docker.internal`, which the CLI passes for you.
  Without it telepresence forwards to `127.0.0.1` *inside the daemon container*, and the
  cluster's request dies as `{"error":"EOF"}` while your local container sits idle.

```bash
# Start the feature first (with backend in workspace.yml's services) — the local container is the intercept target
werkmeister feature up my-feature
werkmeister infra intercept my-feature -s backend --docker-daemon

# From inside the cluster: the header reaches your laptop, bare traffic does not
kubectl run probe --rm -i --restart=Never --image=curlimages/curl:latest --quiet -- \
  curl -s -H "x-feature: my-feature" http://backend.default/

werkmeister infra intercept my-feature --leave -s backend
```

A service can only be intercepted if it declares `k8s_deployment`, `k8s_namespace` and
`k8s_port` in the registry; `werkmeister feature status --intercepts` reports what is interceptable and
what is currently intercepted.

`overrides.telepresence: false` in `~/.werkmeister/config.yaml` turns intercepts off: this
command then fails with `TELEPRESENCE_DISABLED`, and werkmeister starts no telepresence process
on its own. `--leave` still runs, so an intercept left from before can be removed.

Under `with-temp-home` (`WERKMEISTER_TEMP_HOME` equal to `HOME`) or a fixture run, this
command, `--leave` and `--status` refuse (`HOST_SESSION`) before any telepresence call, and `feature down` leaves no intercept: the
telepresence daemon runs once per user, so a temp HOME would still reach it.

#### werkmeister infra connect

Start all shared infrastructure (local + k8s port-forwards)

`werkmeister infra connect`

- `--k8s`: Start/restart k8s port-forwards container only (replaces standalone k8s-connect command)
- `--dry-run`: Print each shared container's environment and mounts, secret values masked; start and change nothing

**`--k8s`** starts or checks only the containerized k8s port-forwards. Starts the `k8s-forwards` Docker container (part of `apps/cli/infra/compose/shared-infra.yml`), which runs one `kubectl port-forward` process per entry in the generated forwards table, all inside a single container. If the container is already healthy, the command says so and does nothing.

The container runs on the `werkmeister-shared` Docker network and is accessible to other containers via the DNS name `k8s-forwards`. Port-forward processes inside the container auto-restart if they disconnect, managed by the container's entrypoint script.

```
=== k8s Connect ===

[info] Attempting to start/restart k8s-forwards container...
[ok]   k8s port-forwards started
```

When no repo that is on for this machine declares a k8s forward, it says so and starts nothing.

If the forwards can't be started, it prints `Failed to start k8s port-forwards.` and points at Docker and your kubeconfig. `werkmeister infra status` lists each forward and whether it is alive.

Without `--k8s`, it starts all shared infrastructure, waits up to 90 seconds for it to settle, then prints a health summary (`caddy`, `k8s-forwards` and any opted-in tools), the issue-tracker check, and the developer-tool links:

```
=== Werkmeister Connect ===

--- Health Summary ---

  caddy                          healthy
  k8s-forwards                   healthy

  All 2 services healthy
```

When no repo that is on declares a k8s forward, `k8s-forwards` is not started, and a container left from before is removed.

**`--dry-run`** prints the environment and mounts each shared container would get, and starts, recreates and writes nothing under `~/.werkmeister/infra`. It only runs `docker compose config`. Containers behind a profile are listed too, whether or not the profile is on. A value taken from your shell, `secrets.env` or `infra.baseline` reads `<redacted>`, or `/<redacted>` when it is an absolute path; only `PATH`, `DOCKER_CONFIG` and the home, state and certificate folders are shown. A value written in the compose file under a secret-looking name is masked too. A variable that is set nowhere reads `(unset)`, as does any other `COMPOSE_` or `DOCKER_` one, and no `env_file` is read. It exits 1 when the files can't be rendered, use `include:`, or take a port, a number or a relative mount path from a masked value. It can't be combined with `--k8s`.

To check a branch's change to `apps/cli/infra/compose/shared-infra.yml` before it merges, build the branch and run `internal branch-cli infra connect --dry-run` (as `werkmeister` or `w9r`) from its workspace. It renders the branch's own file.

#### werkmeister infra proxy-reload

Regenerate Caddyfile and reload Caddy

`werkmeister infra proxy-reload`

Reads all active slot assignments, regenerates `~/.werkmeister/infra/proxy/Caddyfile`, and reloads (or starts) Caddy. Useful after manual config changes or if the proxy gets out of sync.
If Docker gives no answer, or Caddy rejects the config, it says so and exits 1. With no answer the existing routes stay as they are: rerun it once Docker answers.
Warns about routed hostnames that do not resolve to 127.0.0.1 on this machine and prints the `/etc/hosts` line to add.

#### werkmeister infra up

Up the shared infrastructure (Caddy, k8s port-forwards)

`werkmeister infra up`

#### werkmeister infra down

Down the shared infrastructure (Caddy, k8s port-forwards)

`werkmeister infra down`

- `-v, --volumes`: Also remove Docker volumes

#### werkmeister infra restart

Restart the shared infrastructure (Caddy, k8s port-forwards)

`werkmeister infra restart`

#### werkmeister infra stop

Stop the shared infrastructure (Caddy, k8s port-forwards)

`werkmeister infra stop`

#### werkmeister infra status

Show k8s port-forward health

`werkmeister infra status`

- `--json`: Output structured JSON (useful for agent-driven diagnosis)

### Agent context

#### werkmeister skills

Workspace w9r-* skill projection: verify freshness against the werkmeister repo (check) or rewrite it (sync)

`werkmeister skills <action>`

Keeps a workspace's context layer fresh. `check` renders it again and diffs that with what is on disk, exiting 1 with a per-entry report when anything is stale. `sync` rewrites whatever `check` reports. What counts as the context layer depends on the workspace's strategy: for jit, the w9r-* skills in `.claude/skills/` and the gate manifest; for icm, `_shared/standards.md`, the stage contracts and the gate manifest.

Run it from anywhere inside a workspace.

**Examples**

```bash
werkmeister skills check
werkmeister skills sync
```

**Exit codes**

0 when fresh (or synced), 1 when `check` finds drift.

#### werkmeister standards

Validate the configured standards tree (structural regression gate), match paths against it, and change it by PR

`werkmeister standards <action> [files...]`

- `--tree <dir>`: standards tree to check or match (default: the configured one); check then doesn't check the repos' own trees
- `--repo <checkout>`: match: also load \<checkout>/.werkmeister/standards/
- `--title <title>`: pr: the commit's title, and the PR's when it is new
- `--body <text>`: pr: the new PR's description

Checks the configured standards tree for structural errors and exits 1 on any, so a malformed standards edit fails loudly instead of silently dropping out. It also checks each repo's own tree (`<repo>/.werkmeister/standards/`, for every main checkout under `paths.repos_root`) and fails when a repo module reuses a global module's `domain`, or when a repo's `standards` or `standards_remove` names a standard that no module has. A missing module prints a warning and does not fail the check when no service uses the archetype that names it, or when it is one of werkmeister's own defaults for a built-in archetype. A configured tree whose git checkout has uncommitted changes, or commits that are not on origin, also only warns: changes to the standards go by PR. It compares with what was last fetched and fetches nothing itself. A relative link in a standard, or in its `references/`, that points at nothing or leaves the repo also fails the check, which prints its file and target. A target that starts with `/` is read from the repo's root. A link through a symlink is not checked, nor is one between HTML tags with no blank line before it, which GitHub does not show as a link. It prints the tree's path. `--tree <dir>` checks another tree in place of the configured one, such as a branch of the standards repo before you merge it. The repos' own trees are then not checked, only read for the standards a service or a repo names. In `with-fixture-workspace`, `<dir>` must be below the workspace or the fixture and hold no symlink. Unlike `werkmeister skills check`, it is not tied to a workspace.

`match` prints JSON. It names the standards tree it read: the configured one (`overrides.standards_dir`), or the one `--tree` gives. It lists every standard that is not universal, with its `summary`, `applies_to`, `task_signatures` and `references/` folder. For each file given, it lists the standards whose `applies_to` globs match it. Give files relative to the repo's root. Globs match the way the edit gate's do, against the path with the repo folder in front, and `*` and `**` both cross `/`. `--repo <checkout>` also loads that checkout's `.werkmeister/standards/`. In an autonomous workspace, `--tree` and `--repo` (for `check` too) must name a folder inside the workspace, and the `--tree` folder must hold no symlink. It changes nothing. The `standards-coverage` skill calls it.

`check` also validates the shared projects file, `.werkmeister/projects.yaml`, in the folder it checks, `--tree` included. It exits 1 on whatever makes werkmeister ignore that file: an email, a `default`, a key that looks like a secret, or a file that is not a valid `projects:` map. It names the key and never prints its value. A shared Jira project with no email is valid, and so is a folder with no such file.

`check` also validates each standard's eval cases, the folders in `<domain>/eval/`. A case fails when its `case.yaml` does not parse, when `applies_to` does not match its `file`, or when its check does not say "applied" for every `good` sample and "violated" for every `bad` one. It also fails when `seed/` holds anything but Python, JavaScript or TypeScript files, or a path with a name that starts with a dot, since an agent CLI could load such a file as its config. A task must start with a letter and be more than one word, or the CLI could read it as an option. It calls no model and runs no code from the tree: a check is a list of patterns, and each pattern gets 500 ms. An error names the file and the key, and never prints a file's text. A standard with no `eval/` folder is valid.

`edit` and `pr` change the standards by PR, from inside a workspace. `edit` fetches the standards repo, opens a worktree of it at `.werkmeister/standards-edit/` on the branch `<user>/<workspace>-standards`, and prints the folder to edit. Run again, it prints the same folder. `pr --title <title>` commits what is there, pushes it, opens the PR (or adds to the open one), prints its URL and removes the worktree. The PR is a draft while an added line holds `TODO(graduate)`. If a step fails, the edit is kept and running `pr` again finishes it. The configured checkout is never edited, and `werkmeister workspace close` refuses while an edit is not published. When the configured tree is not in a git checkout with an `origin`, `edit` says so and exits 1.

**Examples**

```bash
werkmeister standards check
werkmeister standards check --tree ./standards
werkmeister standards match --repo . apps/werkmeister-dashboard/src/lib/browser-ui.ts
werkmeister standards edit
werkmeister standards pr --title "testing: no sleeps in tests"
```

#### werkmeister notes

Workspace notes (.werkmeister/notes/). `context` prints the latest handoff + open decisions for session-start injection (hook target); `graduate` scaffolds an open decision note into the standards tree.

`werkmeister notes <action> [note_num]`

- `--domain <domain>`: graduate: target \<domain> in the standards tree (omit to infer from refs, or prompt)
- `--kind <kind>`: graduate: content kind to scaffold (omit to prompt)
- `--slug <slug>`: graduate: override the derived reference-file slug

`context` prints the workspace's notes context for a fresh Claude Code window. It is the SessionStart hook's target: it reads the hook's payload on stdin, never fails, and always exits 0.

`graduate` scaffolds an open `decision` note into the standards tree. At a terminal it asks for the domain and kind; otherwise pass `--domain` and `--kind`. It opens a draft PR on the standards repo and leaves the configured checkout alone; `werkmeister standards edit` opens the change again to fill in its placeholders. A standards tree with no git `origin` is written in place instead.

**Examples**

```bash
werkmeister notes context
werkmeister notes graduate 3 --domain testing --kind rule
```

#### werkmeister workflow export

Write an ICM workspace's stages as a workflow folder (workflow.yaml + stages/)

`werkmeister workflow export <workspace>`

- `--to <dir>`: A missing or empty folder to write the workflow into

Writes an ICM workspace's stages as a workflow folder: `workflow.yaml` and one `stages/<name>.md` per stage, read from the workspace's `stages/NN_<name>/CONTEXT.md`, the root `CONTEXT.md` and `AGENTS.md`. It drops what werkmeister adds to each contract (the `## Pre-approved` section, step `0.`, the ask-tool line and the standards line). It turns this workspace's stage paths, worktrees and reload line back into the workflow variables `at:<stage>`, `repos` and `restart` (each written in double braces). Hand edits to the contracts are kept.

`<workspace>` is a workspace name, as `werkmeister workspace list` prints it, or a path (`.` or anything with a `/`). It refuses a workspace that isn't icm, or a `--to` folder that exists and isn't empty. Before it finishes, it loads the folder as `workspace init` would, and removes what it wrote if that fails.

An autonomous workspace never rendered its human checks, so each exported stage uses its self-check as the human check, and the command warns. A workspace that isn't autonomous never rendered its self-checks, so each stage takes its template's self-check when the stage name matches and its human check is unchanged; when the human check was edited, the command warns instead.

Put the folder at `~/.werkmeister/workflows/<type>/` or `<repo>/.werkmeister/workflows/<type>/` to use it: see "Adding your own workflow" in `docs/icm-workflows.md`. A repo's workflow may not grant `workspace serve:*`, `pr autosquash:*`, `pr thread:*` or `pr hold:*`; the command warns when the export carries them.

**Examples**

```bash
werkmeister workflow export sw-1079-workflow-export --to ~/.werkmeister/workflows/review
werkmeister workflow export . --to ../review-workflow
```

#### werkmeister eval

Run a suite of small tickets with a real agent, score each run, compare two runs

`werkmeister eval [command]`

`eval run <suite>` runs each of a suite's small tickets with a real, unattended Claude Code agent, one at a time, each in its own throwaway workspace. It scores every run and writes one JSON results file. `eval compare <a> <b>` prints what changed between two of those files. Use the pair to see whether a change to werkmeister, the standards, the model or the context strategy helps agents or hurts them.

Two suites ship with werkmeister. `standard` has a bug fix, a feature and a refactor, all made up. `replay` has real werkmeister tickets that already merged, each started from the commit before its fix; it needs network access and `pnpm`.

**It spends money.** `--cap-usd` is required: a task starts only when what is spent so far plus `--task-usd` fits under it. Claude Code checks its budget between turns, so a task can end slightly above `--task-usd`.

**Login.** Export `CLAUDE_CODE_OAUTH_TOKEN` (make one with `claude setup-token`), or on macOS keep it in the Keychain item `claude-code-oauth-token`. Without one, nothing runs.

**What a run can reach.** The agent works in a temporary workspace with its own HOME. `gh` and `docker` are stand-ins, `werkmeister` commands that reach outside the workspace are switched off, and the account's connectors are off. The agent is not isolated from your machine: a command that names a real path can still reach it.

**Results.** The file goes to `~/.werkmeister/evals/<suite>-<YYYYMMDD-HHMMSS>.json`, or to `--out`, and is saved after every task. Transcripts, diffs and logs go in the folder of the same name without `.json`. `run` prints only the file's path on stdout, and its progress on stderr.

**Exit codes of `eval run`:**

- `0`: every task ran and was scored, whether or not it passed
- `1`: bad usage, or an error
- `2`: no Claude login
- `3`: some tasks did not run, ended in a Claude Code error, or could not be scored
- `130`: interrupted. The agent is stopped, the file is saved and the temporary workspace is removed

What each score means: `docs/agent-evals.md`.

**Examples**

```sh
werkmeister eval run standard --cap-usd 12
werkmeister eval run standard --cap-usd 12 --context-strategy jit --out jit.json
werkmeister eval run standard --cap-usd 3 --task-usd 1 --model claude-haiku-5-5
werkmeister eval run standard --cap-usd 12 --new-session-at 3
werkmeister eval run replay --cap-usd 8
werkmeister eval compare icm.json jit.json
```

#### werkmeister eval run

Run a suite's tickets with a real agent and score each run; spends money

`werkmeister eval run <suite>`

- `--cap-usd <n>`: The most the whole run may spend, in US dollars
- `--harness <name>`: The agent to run: only claude (default: claude)
- `--model <id>`: The agent's model (default: claude-sonnet-5-6)
- `--context-strategy <id>`: The workspaces' strategy: icm or jit (default: icm)
- `--repeats <n>`: Times to run each task (default: 1)
- `--task-usd <n>`: The most one task may spend (default: 4)
- `--timeout-min <n>`: Minutes before a task is stopped (default: 45)
- `--new-session-at <stages>`: Start a new session at these ICM stage numbers, e.g. 2,4 (default: one session per task)
- `--out <file>`: The results file to write (default: ~/.werkmeister/evals/\<suite>-\<time>.json)

`eval run <suite>` runs each of a suite's small tickets with a real, unattended Claude Code agent, one at a time, each in its own throwaway workspace. It scores every run and writes one JSON results file. `eval compare <a> <b>` prints what changed between two of those files. Use the pair to see whether a change to werkmeister, the standards, the model or the context strategy helps agents or hurts them.

Two suites ship with werkmeister. `standard` has a bug fix, a feature and a refactor, all made up. `replay` has real werkmeister tickets that already merged, each started from the commit before its fix; it needs network access and `pnpm`.

**It spends money.** `--cap-usd` is required: a task starts only when what is spent so far plus `--task-usd` fits under it. Claude Code checks its budget between turns, so a task can end slightly above `--task-usd`.

**Login.** Export `CLAUDE_CODE_OAUTH_TOKEN` (make one with `claude setup-token`), or on macOS keep it in the Keychain item `claude-code-oauth-token`. Without one, nothing runs.

**What a run can reach.** The agent works in a temporary workspace with its own HOME. `gh` and `docker` are stand-ins, `werkmeister` commands that reach outside the workspace are switched off, and the account's connectors are off. The agent is not isolated from your machine: a command that names a real path can still reach it.

**Results.** The file goes to `~/.werkmeister/evals/<suite>-<YYYYMMDD-HHMMSS>.json`, or to `--out`, and is saved after every task. Transcripts, diffs and logs go in the folder of the same name without `.json`. `run` prints only the file's path on stdout, and its progress on stderr.

**Exit codes of `eval run`:**

- `0`: every task ran and was scored, whether or not it passed
- `1`: bad usage, or an error
- `2`: no Claude login
- `3`: some tasks did not run, ended in a Claude Code error, or could not be scored
- `130`: interrupted. The agent is stopped, the file is saved and the temporary workspace is removed

What each score means: `docs/agent-evals.md`.

**Examples**

```sh
werkmeister eval run standard --cap-usd 12
werkmeister eval run standard --cap-usd 12 --context-strategy jit --out jit.json
werkmeister eval run standard --cap-usd 3 --task-usd 1 --model claude-haiku-5-5
werkmeister eval run standard --cap-usd 12 --new-session-at 3
werkmeister eval run replay --cap-usd 8
werkmeister eval compare icm.json jit.json
```

#### werkmeister eval compare

Print what changed between two results files, per task and in total

`werkmeister eval compare <a> <b>`

### Machine

#### werkmeister machine detect

Generate \<repo>/.werkmeister/services.yaml from the repo's package manifests, Dockerfiles, compose, Helm and k8s files (re-runs only add what is missing)

`werkmeister machine detect [repo]`

- `--dry-run`: Show the report and the proposed YAML; write nothing
- `-y, --yes`: Write without asking
- `--assist`: Ask the machine's default harness (Claude unless set) to resolve the fields the scan had to guess
- `--no-assist`: Never ask it

It reads `package.json` and workspaces (npm, pnpm, yarn), Dockerfiles, docker-compose files, Helm charts (rendered with `helm template`), raw k8s manifests and kustomize overlays (`kubectl kustomize`). For each value the report shows where it came from, and every guess is marked. Guesses are written with a `# guessed:` comment, so they're easy to find and fix.

`port_offset` is picked from the offsets no other repo under `paths.repos_root` uses. The shared install service's `node_modules_volume` is named `<repo>-node-modules`, and with a lockfile its command never rewrites the lockfile (for pnpm, `pnpm install --frozen-lockfile`). Infrastructure (redis, postgres and other datastores) gets the next free `k8s_forward_port` from 9050.

Re-running only adds services and keys the file doesn't have yet. Nothing already in the file changes: not values, comments or formatting. After writing, run `werkmeister registry sync`.

`--assist` runs one read-only session of the machine's default harness (`harness:` in `~/.werkmeister/config.yaml`; Claude unless set) over the repo. It only answers the listed questions: a non-Node service's dev command, health path, environment, secrets, `depends_on`, and which service an unmatched Deployment belongs to. Answers are written with `# inferred by --assist:` and never replace a value the scan read from a file.

#### werkmeister machine clean

Remove orphaned volumes and generated files from stopped features

`werkmeister machine clean`

- `--all`: Also clean volumes for currently active features (implies werkmeister down for each)
- `--dry-run`: Show what would be cleaned without actually removing anything

**What it does:**

1. Identifies per-feature Docker volumes (node_modules, build caches, sidecar data) that belong to stopped features: a volume counts only when the feature's own compose project created it, so another project's `myapp-pgdata` is never touched
2. Removes those orphaned volumes
3. Releases stale slot entries (features with no running containers or compose file)
4. Removes the host-load probe containers (`com.werkmeister.role=vm-load`) a killed `docker run` left Created or exited

With `--all`, it first stops all active features (equivalent to running `werkmeister feature down --volumes` for each), then cleans everything.

**When to use:**
- After extended development with many features started and stopped — volumes accumulate
- Before a fresh start: `werkmeister machine clean --all`
- To check what would be cleaned: `werkmeister machine clean --dry-run`

#### werkmeister machine tokens

List daemon tokens with no workspace; --remove deletes them

`werkmeister machine tokens`

- `--remove`: Delete the stale tokens (default: list only)

**What it does:**

1. Lists the files in `~/.werkmeister/tokens` whose name is not a folder under the workspaces root (`paths.workspaces_root`)
2. With `--remove`, deletes them. A workspace's own token is never touched

Without `--remove` nothing changes. If the workspaces root cannot be read or holds no workspace folder, nothing is removed and the command exits 1.

**When to use:**
- Once after upgrading past 0.74.0: core tests from older versions left tokens there (see the release notes for the name prefixes)
- After deleting a workspace folder by hand

A removed token is minted again by the next `werkmeister workspace init` for that workspace.

A workspace that lives outside the workspaces root counts as stale: keep `paths.workspaces_root` correct before using `--remove`.

#### werkmeister machine ingest-login

Sign this machine in to a shared github-ingest stack (GitHub device flow)

`werkmeister machine ingest-login`

- `--broker-url <url>`: The stack's broker URL (https), saved to config.yaml
- `--client-id <id>`: The GitHub App's client ID, saved to config.yaml

**What it does:**

1. Signs this machine in to a shared github-ingest stack with the GitHub App's device flow: it prints a code to enter at github.com/login/device and waits
2. Asks the broker for a session, to check that this GitHub user may use the stack
3. When the broker answers, stores the refresh token in `~/.werkmeister/secrets.env` as `GITHUB_INGEST_REFRESH_TOKEN` (owner-only) with a new `GITHUB_INGEST_MACHINE_ID`, which gives this machine its own event queue
4. Saves the broker URL and client ID it used under `github_ingest:` in config.yaml
5. Removes the old `GITHUB_INGEST_ACCESS_KEY_ID`/`GITHUB_INGEST_SECRET_ACCESS_KEY` lines from secrets.env, since the daemon no longer needs them

No AWS key pair is ever written. The daemon trades the stored token at the broker each hour for 1-hour keys that reach only your own machines' queues.

**When to use:**
- Once per machine, then `werkmeister daemon restart`. `werkmeister machine setup` offers the same sign-in and restarts the daemon itself
- When the daemon log shows `github ingest: sign-in expired; run werkmeister machine ingest-login`

With neither flag, the values come from config.yaml, else from `repo.github_ingest` in a checked-out repo's `.werkmeister/services.yaml`. When two repos name different brokers, pass both flags.

If the broker refuses your GitHub user (no access to a repo the stack serves, or an invite you haven't accepted) or cannot be reached, the command exits 1 and saves nothing: the daemon keeps any key pair it has. See docs/github-ingest.md.

#### werkmeister machine stats

Show Docker container resource usage (CPU, memory)

`werkmeister machine stats`

- `--collect <MINUTES>`: Collect stats over N minutes (default: snapshot only)
- `-i, --interval <SECS>`: Sampling interval in seconds (default: 10)
- `--save`: Save results to stats/ directory

Shows Docker resource usage for every werkmeister container: one snapshot by default, or samples collected over a period.

**Examples**

```bash
werkmeister machine stats                     # snapshot of current usage
werkmeister machine stats --collect 5         # collect for 5 minutes
werkmeister machine stats --collect 30 -i 5   # 30 minutes, 5-second intervals
```

**See also**

`werkmeister machine optimize` compares the same numbers with the configured limits.

#### werkmeister machine optimize

Analyze resource usage vs configured limits, recommend changes

`werkmeister machine optimize`

- `--collect <MINUTES>`: Collect stats over N minutes before analyzing (default: quick snapshot)
- `-i, --interval <SECS>`: Sampling interval in seconds (default: 10)

Compares running containers' actual usage with their configured limits, shows which services are over- or under-provisioned, and recommends changes.

**Examples**

```bash
werkmeister machine optimize              # analyze current usage against the limits
werkmeister machine optimize --collect 5  # collect for 5 minutes first, then analyze
```

#### werkmeister machine setup

Guided machine setup: walks through paths, ingress domains and the ~/.werkmeister service registry, then converges the plugins, the workspace repo checkout, the TLS certificate and the optional issue tracker, Telepresence and VS Code YAML-schema prerequisites

`werkmeister machine setup`

- `--check`: Report prerequisite state without prompting or running any install/update commands
- `--yes`: Non-interactive: accept every default and skip optional installs

The guided first run (and re-run) of a werkmeister machine. It asks everything up front, then walks through each prerequisite that lives outside the checkout: paths, browser, ingress, the service registry, the issue tracker, and optional tools (telepresence, the superpowers plugin, editor settings). It writes the machine-global config in `~/.werkmeister` and converges the rest.

Esc goes back one question and Ctrl-C aborts. Esc stops at a step that already took effect, such as a project you added.

Setup lists the checked-out repos that have a registry fragment and asks which ones this machine develops. Every repo starts ticked. The services and k8s forwards of a repo you untick are left out of the registry; the answer is kept under `disabled_fragments` in `~/.werkmeister/services.local.yaml`. `--yes` and `--check` leave that list alone.

It also writes the workspaces root's `CLAUDE.md`: a generated block between `<!-- >>> werkmeister root >>> -->` markers, refreshed on every run, with your own text below the end marker left alone. A hand-written `CLAUDE.md` with no block changes only if you say yes when setup asks (`--yes` and `--check` never change it). A hand copy in the root's `.claude/skills` of a skill the werkmeister plugin ships is reported, never removed.

Last, when a checked-out repo names a GitHub push events broker (`repo.github_ingest`) and this machine has no sign-in, setup offers to sign in: it prints a code to enter at github.com/login/device, waits, then restarts the daemon. `--yes` prints `werkmeister machine ingest-login` to run later instead. See docs/github-ingest.md.

**Examples**

```bash
werkmeister machine setup           # guided
werkmeister machine setup --check   # report state, change nothing
werkmeister machine setup --yes     # accept every default
```

#### werkmeister machine config

Set up and maintain the machine-global werkmeister config (~/.werkmeister/config.yaml — the single source of truth); regenerates env.sh and wires up ~/.zshenv and the Desktop MCP config

`werkmeister machine config`

- `--write`: Write config.yaml (prompting on a TTY for unset values), regenerate env.sh, and wire up ~/.zshenv and the Desktop MCP config. Without it (or a value to set) the command only prints the config.
- `--repos-root <path>`: Absolute path to the canonical source-repo clones (non-interactive set).
- `--workspaces-root <path>`: Absolute path to the per-feature worktree workspaces (non-interactive set).
- `--show`: Print the resolved config and each value's origin (the default).
- `--check`: Validate config + derived files; nonzero exit on drift.

Sets up and maintains the machine-global configuration, `~/.werkmeister/config.yaml`, the single source of truth. Writing it also regenerates `~/.werkmeister/env.sh` and keeps a managed block in `~/.zshenv` that sources it. The `WERKMEISTER_*` environment variables are derived from the YAML, not read as input.

**Examples**

```bash
werkmeister machine config                       # print the resolved config, origins and the whole YAML with secrets (e.g. jira.api_token) masked; safe for agents
werkmeister machine config --write               # interactive wizard, then write
werkmeister machine config --check               # validate, incl. the workspace repo and its clone, and each Jira project's statuses and board column; nonzero exit on drift
```

#### werkmeister machine migrate

Move ~/.sandbox to ~/.werkmeister and repoint everything that names it: config.yaml, env.sh, the ~/.zshenv block, services.yaml, the pr-watch schedule and workspace compose files; then rewrite workspace hooks, permission rules and with-temp-home, secrets.env and Claude Desktop's args to the noun-group spellings. Safe to re-run; refuses while affected containers are running. <!-- name-check: ignore -->

`werkmeister machine migrate`

- `--workspaces`: Also rename each workspace's .sandbox/ to .werkmeister/. <!-- name-check: ignore -->
- `--check`: Report what would change without writing.

A one-shot move of the pre-rename machine folder to `~/.werkmeister`, repointing every file that carries the old path. Safe to re-run; it refuses while containers the move would break are running. Pull and rebuild the CLI before you migrate.

It also brings what an older CLI wrote up to the noun-group spellings: each workspace's hooks, permission rules and `with-temp-home`, the stale pre-rename MCP token in `secrets.env`, and Claude Desktop's server args. A workspace whose `.env` has no `WERKMEISTER_FEATURE` is listed; run `werkmeister workspace init` there.

It also removes the legacy `~/.werkmeister/slots.json` (container labels replaced it).

It also writes and refreshes the generated block in the workspaces root's `CLAUDE.md`. A hand-written `CLAUDE.md` with no block is left as it is: `werkmeister machine setup` asks before adding one.

**Examples**

```bash
werkmeister machine migrate --check
werkmeister machine migrate --workspaces
```

#### werkmeister cache

Prune the shared build and package caches (`caches:` in the registry) by each one's age or prune rule

`werkmeister cache <action> [name]`

- `--reset`: Empty the cache(s) instead of applying the rule.
- `--force`: Prune a cache even while a running container mounts it.
- `--dry-run`: Report what would be deleted; change nothing.

Applies each shared cache's rule from the registry's `caches:`: `max_age` deletes older entries, `prune` runs the tool's own command. `--reset` empties the cache instead. A cache that a running container mounts is skipped unless `--force`.

**Examples**

```bash
werkmeister cache prune
werkmeister cache prune --dry-run
werkmeister cache prune --reset
```

#### werkmeister registry

Regenerate ~/.werkmeister/services.yaml from every \<repo>/.werkmeister/services.yaml under paths.repos_root (merged under ~/.werkmeister/services.local.yaml)

`werkmeister registry [action]`

- `--check`: Report drift without writing; nonzero exit when stale.
- `--from <worktree>`: Use this checkout's .werkmeister/services.yaml for its repo (needs --out).
- `--out <file>`: Write the registry here instead of ~/.werkmeister/services.yaml.

Regenerates `~/.werkmeister/services.yaml` from every repo's `.werkmeister/services.yaml` fragment under `paths.repos_root`, merged under `~/.werkmeister/services.local.yaml`. It is the same step `werkmeister machine setup` runs, on its own: use it after cloning a new repo. `werkmeister pr status` runs it too when a merged PR changes a fragment and the repo sets `sync_on_merge: auto` ([Ship detection](workspace-lifecycle.md#ship-detection-registry-repo)).

To prove a fragment change before it merges, `--from <worktree>` takes that checkout's `.werkmeister/services.yaml` in place of its repo's fragment under `paths.repos_root`, and `--out <file>` writes the merged registry there instead of `~/.werkmeister/services.yaml` (which is never touched, nor is `services.local.yaml` seeded). `--check` compares against `--out` the same way.

**Examples**

```bash
werkmeister registry            # regenerate (sync is the default action)
werkmeister registry --check    # report drift; nonzero exit when stale
werkmeister registry --from ./werkmeister --out /tmp/services.yaml          # branch fragment, temp registry
werkmeister registry --check --from ./werkmeister --out /tmp/services.yaml  # is that file current?
```

#### werkmeister budget

The scheduler's budget, the slots held, the features Waiting for room, and whether a workspace fits

`werkmeister budget [command]`

Shows the scheduler's budget and who is using it:

- The memory and CPUs a feature's containers may take in total: `budget:` in `~/.werkmeister/config.yaml`, else the Docker engine's memory less 1 GiB and no CPU limit. A CPU limit is a cap, not use, so the CPU-heavy steps, a setup install and `with-temp-home`, wait on measured host load instead. `budget.cpus` still caps the sum of the CPU limits. A setup whose install stamp is current costs nothing, since it only checks the stamp.
- The host-load ceiling that `with-temp-home`, and a start that runs a setup service, wait under (not on macOS).
- Whether a start that doesn't fit may stop features whose session is idle or waiting on a person (and a person's `feature up` a working autonomous one).
- The **Sessions** running in workspaces labelled `focus`, against `budget.sessions` (default 4; 0 is no limit). A session doesn't count once every PR its workspace needs is open (not a draft) or merged.
- The features holding a slot.
- Each **Running** feature with the CPUs and memory it holds, its session state (idle, waiting on a person, working, a person's workspace) and whether a run is in flight. In flight means a `docker exec` running in its containers, or a paused session. Such a feature is never stopped for room or as idle, unless it waits on a person. Then only a pause, its live gate, or an exec within 5 minutes of its question keeps it.
- The features **Waiting** for room in admission order (gate starts first), each with what it waits to start, what that costs, and how long it has waited.

It reads only: with the host daemon up it asks the daemon for the queue, otherwise it reads `~/.werkmeister/scheduler/` itself. When Docker gives no reply in 5 seconds it says so and shows the rest, with what runs as unavailable (`docker_silent: true` with `--json`).

`budget fits <workspace>` answers whether that workspace's `feature up` would be admitted now. It takes the cost from the workspace's compose services, sized as the scheduler sizes it. The scheduler's own admission then checks that against what runs and what admitted starts have reserved, with the Mac's load under `budget.host_load_mac` and nobody in the waiting queue. A fit reserves that cost in `~/.werkmeister/scheduler/starting.json` for 10 minutes or until its containers run, so a session started on it counts before its first `feature up`. It exits 0 when it fits, 75 when it doesn't yet, and 1 when it never fits the whole budget or Docker can't be read. On 75 it prints what it needs against what is free, the Mac's load and limit when that holds it, and the waiter it is behind. `--wait` re-checks every 30 seconds until it fits, printing the reason again only when it changes. `--json` prints one line per answer.

`budget fits` also exits 75, with `doesn't fit yet: sessions 3 of 3`, while the machine runs as many sessions as `budget.sessions` allows. `--sessions <n>` checks against that number instead. The limit doesn't hold a workspace that already has a live session, isn't labelled `focus` or has every PR open (not a draft) or merged, since starting it adds no counted session.

`budget starts` changes the list of wave sessions the host daemon still has to open. `/next-wave` adds to it, and `budget status` shows it under **Wave starts** (`starts` with `--json`, null when the saved list can't be read). Every 30 seconds the daemon opens at most one session, the first that waits, when fewer sessions run than the limit and `budget fits` would say yes.

- `add <workspace>...` puts workspaces at the end, in the order given. Each must be a folder directly under the workspaces root, labelled `focus`; if one isn't, none is added. One that already has a live session is left out. `--cap <n>` sets the session limit for these workspaces instead of `budget.sessions`. Adding one that failed or wasn't confirmed tries it again.
- `remove <workspace>` takes one off. `clear` empties the list. Neither closes an open session, and both leave alone one that is starting right now.
- `pause` starts nothing more until `resume`.

Sessions open where `add` ran, a VS Code terminal or a Terminal window (`WERKMEISTER_LAUNCHER` forces either), and off macOS in tmux. `budget starts` exits 0 when done, 1 when it refused and changed nothing, and 3 when `add` or `resume` saved the list but no daemon runs, so nothing starts until `werkmeister infra connect`.

**Examples**

```sh
werkmeister budget status
werkmeister budget status --json
werkmeister budget fits ~/features/sw-1203-capacity --wait
werkmeister budget starts add sw-1203-capacity sw-1204-limits --cap 3
werkmeister budget starts pause
```

#### werkmeister budget status

Show the budget, the slots held and the features Waiting for room

`werkmeister budget status`

- `--json`: Print JSON

#### werkmeister budget fits

Exit 0 when a workspace's feature up would be admitted now with nobody queued, and reserve its room

`werkmeister budget fits <workspace>`

- `--sessions <n>`: Check against this many sessions instead of budget.sessions; 0 is no limit
- `--wait`: Re-check every 30 s until it fits
- `--json`: Print JSON

#### werkmeister budget starts

Change the list of wave sessions the daemon opens as room comes free

`werkmeister budget starts <action> [workspaces...]`

- `--cap <n>`: With add: start these only under this many sessions instead of budget.sessions; 0 is no limit

#### werkmeister metrics rebuild

Backfill the metrics event log from record branches, GitHub and transcripts

`werkmeister metrics rebuild`

**What it does:**

1. Clones the workspace repo (the origin of its clone under `<repos_root>`, else `overrides.workspace_repo`) into a temporary bare clone, removed when the command ends. The shared checkout is never fetched into or written
2. On each record branch except the default one, first: copies the lines of its `metrics.jsonl`, the events its close-out pushed (a teammate's too). It also caches the branch's `usage.json` in `~/.werkmeister/metrics/usage-branches.jsonl`, rewritten each run, for the `metrics` report's per-person and per-work-type rollups. The cached line carries the branch's git author email and its `.werkmeister/workspace.yml` `work_type` (`unknown` when the file can't be read or has none, never guessed)
3. On each record branch: writes `stage.done` for each stage at the commit that first filled its `output/`, and `pr.open` / `pr.merged` at GitHub's `createdAt` / `mergedAt` for each PR file's `url:` (through `gh`). The ticket comes from the branch's `usage.json`. From the same PR's GitHub timeline it writes `pr.ready`, `pr.draft`, `pr.review` and `pr.queue`, one per timeline item, and for each `release` in the log a `release.queue` at the time the Changesets version PR that shipped it entered the merge queue
4. Writes `ask` / `answer` pairs (AskUserQuestion, ExitPlanMode) from the workspace's Claude Code transcripts still on disk
5. Writes `coverage` rows from the CI `coverage-summary` artifacts of each GitHub repo those PRs are in (through `gh`), one per package per run: `ci-pr` for a pull request run, `ci-main` for a merge-queue run
6. Appends each new line to `~/.werkmeister/metrics/events-YYYY-MM.jsonl`, the month of the event's own time
7. Reads the project's bugs from the tracker (Jira only, one search per project). A bug linked "relates to" or "is caused by" to a ticket after a workspace shipped it gets a `defect.escaped`, at the time of the link. A tracker it can't read warns and adds nothing

Re-running adds nothing: a stage, a PR event, a transcript session, a slice line or a CI run already in the log is skipped. A stage or PR line an earlier rebuild logged without its run's `run_id` gets the `run_id` in place.

For a run closed out before its slice was pushed, it cannot rebuild `queue.*`, `gate.*`, `release` or wrap-up asks: nothing on disk holds them.

**When to use:**
- Once after upgrading to a version with the metrics event log, to cover earlier work
- Before the `metrics` report, for the team view: it brings in every teammate's closed-out runs
- Before transcripts age out (Claude Code prunes them after about 30 days), to keep their ask/answer times

The command only appends to the event log; `usage-branches.jsonl` is a cache it rewrites, or keeps as is with a warning when reading the branches' `usage.json` fails. Copy `~/.werkmeister/metrics` first if you want to undo a run.

#### werkmeister daemon

The host daemon (the MCP server on port 3002)

`werkmeister daemon [command]`

The host daemon is the werkmeister MCP server on port 3002 (`overrides.mcp_port`). The VS Code extension, the SessionEnd stop and the scheduler reach it over HTTP. Once it is installed, launchd keeps it up on macOS and a systemd user unit (`~/.config/systemd/user/werkmeister-daemon.service`) on Linux. Elsewhere, or on a Linux machine without a user systemd (WSL with systemd off, a container), `werkmeister infra connect` starts it with a PID file.

- `status` says whether it is serving, which build it loaded (`stale (loaded <x>, on disk <y>)` after a rebuild or upgrade), and whether the launchd agent or systemd unit is installed and current.
- `install` writes or refreshes the launchd agent or systemd unit: the same step `werkmeister machine setup` offers.
- `uninstall` removes the agent or unit and stops its copy; `infra connect` starts it again.
- `restart` restarts it, through launchd or systemd when one owns it.
- `ahp-url` prints the address that lets VS Code's Agents window, or another Agent Host Protocol client, list the relayed sessions and follow them, read-only. The address contains a token kept in `~/.werkmeister/ahp-token`, made on first use. Anyone who has the address can read those conversations. `--new-token` replaces the token, and clients using the old one are cut off within 30 seconds.

Under launchd or systemd the daemon restarts itself on a new build: once its entry changes and no call or queued feature is in flight, it exits and the service manager starts it on the new code. A PID-file daemon only reports `stale`; run `restart`. The CLI warns once per run when it reaches a daemon on another build.

Claude Code and Claude Desktop sessions reach it through `werkmeister internal mcp`, a stdio proxy, so a running session gets the new build's tools without a `/mcp` reconnect. Only a change to the proxy itself needs a reconnect or a session restart; the release notes say when.

**Examples**

```sh
werkmeister daemon status
werkmeister daemon install
werkmeister daemon ahp-url
```

#### werkmeister daemon status

Say whether the daemon is serving and its launchd agent or systemd unit is current

`werkmeister daemon status`

- `--json`: Print JSON

#### werkmeister daemon install

Install or refresh the launchd agent (macOS) or systemd user unit (Linux)

`werkmeister daemon install`

#### werkmeister daemon uninstall

Remove the launchd agent or systemd unit; `infra connect` starts the daemon again

`werkmeister daemon uninstall`

#### werkmeister daemon restart

Restart the daemon, through launchd or systemd when one owns it

`werkmeister daemon restart`

#### werkmeister daemon ahp-url

Print the address that lets VS Code's Agents window follow the relayed sessions, read-only

`werkmeister daemon ahp-url`

- `--new-token`: Replace the token; clients using the old one are cut off

<!-- /generated -->

## Debugging

Set the `WERKMEISTER_DEBUG` environment variable to get full stack traces on errors:

```bash
WERKMEISTER_DEBUG=1 werkmeister up my-feature
```
