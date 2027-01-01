# Werkmeister

[![Coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fwerkmeister.io%2Fcoverage%2Fbadge.json)](https://werkmeister.io/coverage/)

Werkmeister is a human-gated software factory: agents work each ticket through
its stages in its own git worktree and containers, and stop at a gate for a
person to decide what to build, whether it is right, and when it ships.
Its CLI is `werkmeister`, or `w9r` for short.

Turborepo monorepo ([pnpm](https://pnpm.io) workspaces + [Turbo](https://turbo.build)).

pnpm is for working on this repo. To *use* Werkmeister, nothing changes: the
published package doesn't depend on the repo's package manager, so
`npx werkmeister machine setup` and `npm install -g werkmeister` work as they always have
(see "Install the CLI without a clone").

Docs: <https://werkmeister.io/>

New here? Start with the [Quick Start](docs/quick-start.md).

## Workspaces

<!-- generated:workspaces -->

| App | Path | What |
| --- | --- | --- |
| `werkmeister` | [apps/cli](apps/cli) | Human-gated software factory CLI: one agent per ticket, each in its own git worktree and containers |
| `docs-site` | [apps/docs-site](apps/docs-site) | The public docs site: VitePress over the repo's docs, in place. |
| `github-ingest` | [apps/github-ingest](apps/github-ingest) | AWS infra for GitHub push events: a GitHub App webhook hits a Lambda function URL that checks the signature and queues the event in SQS, which the werkmeister daemon long-polls. |
| `werkmeister-dashboard` | [apps/werkmeister-dashboard](apps/werkmeister-dashboard) | The localhost workspaces dashboard and the --browser-form page. |
| `werkmeister-mcp` | [apps/werkmeister-mcp](apps/werkmeister-mcp) | The werkmeister MCP server: every tool over authenticated HTTP (the host daemon), including the MCP App UI tools and the App pages they serve, plus dist/proxy.js, the stdio proxy each session runs. Bundled into the CLI. |
| `werkmeister-tui` | [apps/werkmeister-tui](apps/werkmeister-tui) | Spike: the VS Code workspace cards as a terminal UI, on Bun + OpenTUI. It runs under Bun, so the other packages keep their Node 22 floor. |

| Package | Path | What |
| --- | --- | --- |
| `werkmeister-core` | [packages/werkmeister-core](packages/werkmeister-core) | werkmeister's shared library. Its public API is werkmeister-core/sdk; every other entry point is internal. |
| `werkmeister-eval` | [packages/werkmeister-eval](packages/werkmeister-eval) | Evaluation suites for werkmeister, run against real agent CLIs: the agent eval harness behind `werkmeister eval` (SW-1491) and standards delivery (SW-1536). |
| `werkmeister-ui` | [packages/werkmeister-ui](packages/werkmeister-ui) | The UI modules apps/werkmeister-dashboard and apps/werkmeister-mcp share, and the non-DOM workspace display model every surface reads. |
| `werkmeister-vscode` | [packages/werkmeister-vscode](packages/werkmeister-vscode) | Manage werkmeister feature workspaces — container state, Telepresence intercepts, and the werkmeister CLI lifecycle — from a VS Code side view. |

<!-- /generated -->

`werkmeister-core` is the shared dependency every workspace builds on — the CLI,
the dashboard and the VS Code extension all read the same machine config through
it. `werkmeister-ui` is shared by the UI surfaces (dashboard, MCP server, VS Code
extension). Only the CLI publishes; everything else is private.

Every workspace here can also be run as a Werkmeister service of its own, so a feature
workspace can develop Werkmeister inside Werkmeister — see "Self-hosting the Werkmeister repo"
in [docs/configuration.md](docs/configuration.md).

## Install from a clone

This runs everything from your checkout: the CLI, the Claude Code plugin, the
VS Code extension and the host daemon. Clone the repo somewhere permanent, then
let Claude Code do the install:

```bash
git clone https://github.com/jbbz-sandbox/werkmeister.git ~/repos/werkmeister
cd ~/repos/werkmeister
claude
```

In that session, run `/install-from-repo`. It checks the machine, asks before it
replaces an npm or marketplace install, and verifies the result. The skill is in
[.claude/skills/install-from-repo](.claude/skills/install-from-repo/SKILL.md).

### By hand

You need Git, Node.js 22.18 or later, and Docker with Compose v2.

1. Put `pnpm` on PATH, at the version `package.json` pins, and build:

   ```bash
   corepack enable pnpm
   pnpm install --frozen-lockfile && pnpm run build
   ```

   If `corepack enable` fails with `EACCES`, put the shim in npm's global folder:
   `corepack enable --install-directory "$(npm prefix -g)/bin" pnpm`.

2. Link the CLI and the plugin:

   ```bash
   WERKMEISTER_REPO="$PWD" bash plugins/werkmeister/skills/install-check/check.sh --fix
   ```

   This runs `npm link` in `apps/cli`, which puts `werkmeister` and `w9r` on PATH
   and replaces an npm install. It also adds `plugins/werkmeister` to
   `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json`, so Claude Code loads the
   plugin from the checkout. It reports the drift it fixed and exits 1.

3. If you had the plugin from the marketplace, remove it. An installed copy
   overrides the one in your checkout:

   ```bash
   claude plugin uninstall werkmeister@werkmeister
   ```

4. Set up the machine. Do this after step 2: setup skips the marketplace plugin
   when it finds the plugin folder from your checkout.

   ```bash
   werkmeister machine setup            # a new machine: the guided wizard
   ```

   On a machine that is already set up, keep your answers and move the paths and
   the daemon to the checkout:

   ```bash
   werkmeister machine config --write
   werkmeister daemon install
   ```

5. Build and install the VS Code extension. Setup can't do this from a checkout,
   because only the published package ships the `.vsix`:

   ```bash
   pnpm --filter werkmeister-vscode install:local
   ```

   On a remote machine, run it in VS Code's own terminal.

6. Check the result. It should end with `RESULT clean`:

   ```bash
   bash plugins/werkmeister/skills/install-check/check.sh
   ```

Then restart Claude Code, reload the VS Code window and open a new shell.

### Update or remove it

The global `werkmeister` is a symlink into this checkout, so don't move or delete
the clone while it is linked. To pull `main`, rebuild and sync the registry, run:

```bash
bash plugins/werkmeister/skills/install-check/check.sh --pull
```

Run it between waves of work, because it changes the CLI under running
workspaces. On a remote machine, run it in VS Code's own terminal, so that it can
also reinstall the VS Code extension. Anywhere else, it prints the command to run
there.

After a pull without a rebuild, the CLI keeps running the old bundle. It prints a
one-line warning on stderr that names both commits and the rebuild command,
`pnpm turbo run build --filter=werkmeister`.

To run the CLI without linking it, use `apps/cli/werkmeister` from the checkout.
To remove the link, run `npm rm -g werkmeister`, and take `plugins/werkmeister`
out of `CLAUDE_CODE_PLUGIN_DIRS`.

Linking replaces any registry install of the CLI, and the reverse is also
true. See the caveat at the end of the next section.

## Install the CLI without a clone

`werkmeister` is published to npmjs.com, so a machine that only needs to *run*
the CLI never has to clone this repo, and no token is needed. Install from
**outside** any checkout of this repo (see below):

```bash
cd ~
npx werkmeister machine setup    # installs globally, then runs the wizard
```

To check what's published, run `npm view werkmeister version`.

**Don't run the `npx` line inside a checkout of this repo.** npx can pick the
checkout's own `werkmeister` package over the registry (in `apps/cli` it always
does), so it silently runs your checkout's CLI: nothing is installed,
`werkmeister` stays off your PATH, and `setup` records the checkout as
`werkmeister_root`.

That one command is the whole onboarding. npx only bootstraps: the wrapper sees
it is running from `~/.npm/_npx/<hash>/`, installs itself globally, and re-execs
the stable copy before doing any work. It has to — npm re-hashes and garbage-
collects that cache, while `setup` persists `werkmeister_root` into
`~/.werkmeister/config.yaml` and the compose generator bakes it into every
workspace's `compose.yml` as a bind mount. Running for real from the
cache would pin permanent state to a directory that is going to vanish.

`npm install -g werkmeister && werkmeister machine setup` is the same thing
spelled out, if you would rather see the install happen. It is unaffected by the
current directory.

npm 11 warns that it skipped install scripts for `protobufjs`, `ssh2` and
`cpu-features` (`npm warn allow-scripts …`). Ignore it — don't allow them. All
three come in through `dockerode`: `protobufjs`'s only prints a version warning,
and the other two compile optional native add-ons used only for Docker over SSH,
which falls back to pure JS anyway. Allowing them just adds a `node-gyp` build
that needs Xcode's tools.

The package is a single esbuild bundle plus `apps/cli/infra/` — the templates, compose
files, proxy UI and skills the CLI reads at runtime. `werkmeister-core` and the
CLI's other libraries are bundled in, so the only dependencies npm resolves are
`dockerode`, `@aws-sdk/client-sqs` and, optionally, `@anthropic-ai/claude-agent-sdk` (asks Claude for
refine, issue distillation and `detect --assist`, unless
[another harness](docs/harnesses.md#the-machines-default-harness) is the machine's default). `werkmeister machine setup` still seeds `~/.werkmeister` exactly as it does from a
checkout, which is what makes the two installs interchangeable. The MCP server
(`apps/werkmeister-mcp`, every tool) is bundled in too, as `dist/mcp.js`: `werkmeister internal mcp`,
`werkmeister infra connect`'s MCP server on 3002 and the `werkmeister` plugin's MCP
entry all work from the package. What stays checkout-only is the workspaces
dashboard (`apps/werkmeister-dashboard`): the localhost browser page and the MCP App
UI bundles, so on a package install the App tools answer in text.

One caveat if you keep both: `werkmeister_root` is self-derived and last-writer-wins
in `~/.werkmeister/env.sh`, so whichever CLI you last ran `werkmeister machine config --write` from owns
that pointer. Pick one per machine.

### Releasing

Releases run on [Changesets](https://github.com/changesets/changesets); nobody
publishes by hand. In a PR that changes anything user-visible:

```bash
pnpm changeset         # pick a bump, write a one-line description
```

That writes `.changeset/<name>.md` — commit it with the PR. **Name
`werkmeister`, even for work that lives in `werkmeister-core`:** the
description lands in the changelog of whichever package the changeset names, and
the CLI is the one anyone reads. `werkmeister-core` and `werkmeister-vscode` are
`fixed` to the CLI, so their versions follow either way.

On merge to `main`, the `release` job in `.github/workflows/ci.yml` opens (or
updates) a **"chore: version packages"** PR carrying the version bumps and
`CHANGELOG.md`. Once a day (06:00 UTC), if its CI is green and the merge queue
is empty, `.github/workflows/queue-version-pr.yml` queues it, and its merge
publishes to npmjs.com and tags the release, so one release carries the day's
merges. Force one with `gh workflow run queue-version-pr.yml`. To hold a
release, close that PR or unset the `RELEASE_APP_ID` variable. While the version
PR sits in the merge queue GitHub refuses pushes to its branch, so a merge in
that window skips the version step with a notice; the push that lands the
version PR versions that merge's changesets (`scripts/release-plan.mjs`, SW-1266).

If main's version is not on npm yet while changesets are pending (a version
commit that landed alongside one), the job publishes it first, then versions the
rest. A pending changeset that names only ignored packages is never consumed, so
when every pending one is like that the job publishes rather than open an empty
version PR (`scripts/publish-first.mjs`, SW-1267).

`release` runs only once the commit is tested: by a green merge-queue run
of that exact commit (the `queued` job checks, and the push then skips its
own test jobs), or else by the push's own `test`, `core-test` and
`node-floor` jobs. So nothing publishes untested; npm will not accept a re-publish of a
version. The job publishes through npm trusted publishing (OIDC): npmjs.com
trusts `.github/workflows/ci.yml` in this repo, so no npm token is stored anywhere.
Changesets runs `pnpm publish`, which packs the tarball (turning `workspace:*`
into real versions) and hands it to the npm CLI for the upload, so the OIDC
exchange is npm's (≥ 11.5.1, bundled with the job's Node 24).

Trusted publishing can't create a package, so before `changeset publish` the
job runs `scripts/check-npm-packages.mjs`: if any public workspace package is
not on npm yet, it publishes nothing and prints these steps (SW-711). To
bootstrap a new package, before merging the version PR that first releases it:

1. Publish a `0.0.0` placeholder by hand: `npm publish --access public` from a
   copy of the package with `"version": "0.0.0"`.
2. Make this workflow its trusted publisher:
   `npm trust github <pkg> --file ci.yml --repo jbbz-sandbox/werkmeister --allow-publish`
   (npm 11.18 requires a permission flag).
3. Rerun the release job.
4. `npm deprecate <pkg>@0.0.0 "placeholder"`.

The version PR is pushed with a GitHub App's token so its own CI runs without
anyone approving it. The App needs Contents and Pull requests (read and write)
on this repo, no webhook; its ID goes in the repo variable `RELEASE_APP_ID` and
its private key in the secret `RELEASE_APP_PRIVATE_KEY`. Without them the job
falls back to `GITHUB_TOKEN`, and GitHub holds the version PR's CI until someone
approves it in the Actions tab.

`0.1.0` predates this and was published by hand from `main` at `7d77cf6`.

## First-time setup

The CLI's machine configuration lives in `~/.werkmeister`, not in this checkout —
it describes your machine (where your repos are, which services exist, which
hostnames the ingress terminates), so it is not something the repo can ship.
[Install from a clone](#install-from-a-clone) covers when to run the wizard. To run
it on its own from a built checkout:

```bash
apps/cli/werkmeister machine setup            # guided wizard
```

The wizard walks through your repo/workspace paths, the ingress base domains,
and the service registry (generated from each repo's `.werkmeister/services.yaml`),
then converges the rest: the `werkmeister` plugin (plus the optional
`superpowers` plugin, if you say yes), the companion workspace repo checkout, a TLS
certificate covering every routed hostname, and the issue-tracker and
Telepresence prerequisites. It is safe to re-run — nothing already configured
is overwritten.

```bash
apps/cli/werkmeister machine setup --check    # report drift; no prompts, no writes
apps/cli/werkmeister machine setup --yes      # non-interactive (CI); accepts defaults, skips optional installs
apps/cli/werkmeister pr watch --install   # schedule PR callbacks for terminal sessions (setup offers this)
```

`werkmeister feature up` will fail until `~/.werkmeister/services.yaml` exists, and will tell
you to run `werkmeister machine setup`.

| File | What |
| --- | --- |
| `~/.werkmeister/config.yaml` | Paths, ingress domains, optional Jira credentials — the single source of truth. |
| `~/.werkmeister/services.yaml` | Service registry — GENERATED from each repo's `.werkmeister/services.yaml`; do not edit. |
| `~/.werkmeister/services.local.yaml` | Per-machine registry overrides (`k8s_context`, …), merged last. |
| `~/.werkmeister/ports.yaml` | Feature-slot port allocation. |
| `~/.werkmeister/secrets.env` | Real credentials, as `<SERVICE>__KEY` or shared `KEY`. Each service gets the keys it declares in its own workspace `.env.<service>`. Never committed. |
| `~/.werkmeister/env.sh` | Generated `WERKMEISTER_*` exports, sourced by `~/.zshenv` and the CLI wrapper. |
| `~/.werkmeister/corp-ca.crt` | Corporate TLS-proxy root(s), trusted by image builds. Auto-populated on macOS; see below. |

### Behind a TLS-intercepting proxy

On a corporate network that intercepts TLS (Netskope, Zscaler, Palo Alto), the
`k8s-forwards` image build fails: `apk add` can't verify the proxy-minted cert
served for `dl-cdn.alpinelinux.org`, and shared infra comes up degraded.

`werkmeister infra connect` handles this automatically on macOS — it extracts the proxy
root(s) from the System keychain into `~/.werkmeister/corp-ca.crt`, which the build
mounts as a BuildKit secret and appends to alpine's trust store. Off-proxy the
file is empty and the build is unchanged.

Auto-extraction matches a fixed list of vendor certificate names, so a vendor
outside that list — or a non-macOS host — needs the CA placed by hand:

```bash
# any PEM bundle; werkmeister never overwrites a file that already has a cert in it
cat /path/to/corp-root.crt > ~/.werkmeister/corp-ca.crt
apps/cli/werkmeister infra connect
```

The symptom that this is what you're hitting: `docker compose build` failing on
`k8s-forwards` with a certificate verification error from `apk`.

Public hostnames are **derived**, not restated: a service that declares a
`feature_router:` block in `services.yaml` is served at
`<service>.<ingress.local_domain>`, and that one list drives the Caddy site
blocks, the certificate SANs and your `/etc/hosts` entries together. Set
`hostname:` on the service to override it.

## Commands

Run from the repo root — Turbo fans each task out across the workspaces that define it:

```bash
pnpm install        # install all workspace deps (each package gets its own node_modules)
pnpm run build      # turbo run build
pnpm run typecheck  # turbo run typecheck
pnpm run test       # turbo run test
pnpm turbo run test:coverage   # V8 coverage per package + merged summary (docs/coverage.md)
pnpm run dev        # turbo run dev (dashboard watch/serve)
pnpm run docs:check # docs vs. code: retired names, paths, commands, MCP tools (after build)
pnpm turbo run test --filter=werkmeister   # one package (and what it depends on)
```

The CLI launcher lives at [apps/cli/werkmeister](apps/cli/werkmeister).

## Local Kubernetes bootstrap

The local cluster is set up from the **demo-services** repo, checked out
alongside this one under `paths.repos_root`. demo-services is the example app we
develop and test Werkmeister against: a backend and a frontend, with postgres and
redis as shared cluster infra. It isn't public, so to try Werkmeister, point it at
your own repos; wherever the docs name `demo-services`, read it as an example of
that shape.

```bash
cd ../demo-services
kubectl config use-context orbstack
./bin/bootstrap-k8s-env.sh   # shared infra: postgres + redis
./bin/deploy.sh              # the demo backend + frontend
```

Shared infra (postgres, redis) is deployed from there too — the Werkmeister
`k8s-forwards` container tunnels those Services into the docker world on the
ports the generated feature `.env` expects.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
Third-party libraries, required software, container images, optional integrations
and their licences: [docs/third-party.md](docs/third-party.md).
