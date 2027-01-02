# Third-party software and licences

Every external library, program, container image and service Werkmeister depends on, with its licence. Werkmeister itself is Apache-2.0 ([LICENSE](../LICENSE), [NOTICE](../NOTICE)). The list of bundled npm packages is generated from the build ([All bundled packages](#all-bundled-packages)); the rest was taken from the code. The npm part is enforced in CI by `pnpm run licenses` ([Checking npm licences](#checking-npm-licences)). The rest is checked by hand, so update this file whenever you add an image, a host command or an integration.

**Categories**

| Category | Meaning |
|---|---|
| bundled | inlined into a file Werkmeister publishes (`dist/*.js`, the .vsix). Werkmeister redistributes it, so its licence terms apply to us |
| installed | a runtime dependency of the `werkmeister` or `werkmeister-core` npm package. The user's npm downloads it from the registry; Werkmeister doesn't redistribute it |
| required | host software the person installs before Werkmeister works |
| dev-only | needed to build, test or release from a checkout. Never shipped |
| optional | an integration Werkmeister works without. The person opts in ([Optional integrations](#optional-integrations)) |

Versions: `range` is what package.json declares, `→ x.y.z` is what pnpm-lock.yaml resolves to.

## What the published package contains

`npm pack --dry-run` in `apps/cli`:

| Path | What it is |
|---|---|
| `dist/main.js`, `dist/lib/*.js`, `dist/mcp.js`, `dist/mcp-proxy.js` | minified ESM bundles (esbuild, `apps/cli/esbuild.mjs`) of the CLI, the gate/hook entries, the MCP server and its stdio proxy. They inline `werkmeister-core`, `apps/werkmeister-mcp` and the npm packages in [All bundled packages](#all-bundled-packages) |
| `dist/THIRD-PARTY-LICENSES.txt` | the name, version, licence and full licence text of each package inlined above. The build writes it from esbuild's metafile (packages that contribute bytes to an output) and fails if a bundled package has no licence file |
| `dist/LICENSE`, `dist/NOTICE` | copies of the repo's files, written by the same build |
| `dist/werkmeister-workspaces.vsix` | the VS Code extension, built in `prepack` (see [vsix](#vs-code-extension-vsix)) |
| `infra/**` | compose files, Dockerfiles, nunjucks templates, JSON schemas, skills and a script |
| `bin/generate-certs.sh`, `werkmeister`, `w9r`, `README.md`, `CONVENTIONS.md`, `package.json` | the wrappers and docs |

The minified bundles also keep the `/*! … */` licence banners some packages carry, because the build leaves `legalComments` at its `eof` default. Most packages (commander, yaml, zod…) carry no such banner, so `THIRD-PARTY-LICENSES.txt` is where their required notice actually ships.

### werkmeister-core

`npm pack --dry-run` in `packages/werkmeister-core`: `dist/` (the `tsc` output, `.js` and `.d.ts`), `README.md`, `CHANGELOG.md`, `LICENSE`, `NOTICE` and `package.json`. It bundles no third-party code. Its `dependencies` install from npm: ajv, dockerode, jsonc-parser, markdown-it, nunjucks, tar-fs, yaml, @types/dockerode and @types/tar-fs, all in the tables below. @anthropic-ai/claude-agent-sdk is an optional `peerDependency`: a consumer that uses the `ask` helpers installs it beside core.

## npm dependencies

### Bundled into the CLI (`dist/*.js`)

These are the direct dependencies. All are devDependencies of `apps/cli`, or dependencies of the private workspaces it inlines, so none of them is installed at runtime.

| Package | Version | SPDX | Where used |
|---|---|---|---|
| commander | ^13.1.0 → 13.1.0 | MIT | CLI argument parsing (`apps/cli`) |
| @inquirer/prompts | ^8.5.2 → 8.5.2 | MIT | `setup` / interactive prompts (`apps/cli`) |
| yaml | ^2.9.0 → 2.9.0 | ISC | config and workspace files (`werkmeister-core`, `apps/cli`, dashboard) |
| nunjucks | ^3.2.4 → 3.2.4 | BSD-2-Clause | compose / Caddyfile / env templates (`werkmeister-core`) |
| ajv | ^8.20.0 → 8.20.0 | MIT | services-fragment schema validation in `detect` (`werkmeister-core/src/fragment_detect/validate.ts`) |
| jsonc-parser | ^3.3.1 → 3.3.1 | MIT | comment-preserving edits to VS Code settings in `setup` (`werkmeister-core/src/machine_setup.ts`) |
| markdown-it | ^14.3.0 → 14.3.2 | MIT | reading the links in a standard, in `standards check` (`werkmeister-core/src/standards.ts`) |
| tar-fs | ^2.1.5 → 2.1.5 | MIT | tar streams for the Docker API (`werkmeister-core/src/docker.ts`) |
| @modelcontextprotocol/sdk | ^1.30.0 → 1.30.0 | MIT | MCP server (`apps/werkmeister-mcp`, bundled as `dist/mcp.js`) |
| @modelcontextprotocol/ext-apps | ^1.7.0 → 1.7.4 | MIT | MCP App resources (`apps/werkmeister-mcp`) |
| express | ^5.1.0 → 5.2.1 | MIT | MCP HTTP transport (`apps/werkmeister-mcp`) |
| zod | ^4.4.3 → 4.4.3 | MIT | MCP tool schemas (`apps/werkmeister-mcp`) |
| @microsoft/agent-host-protocol | 1.1.0 → 1.1.0 | MIT | the daemon's `/ahp` (`apps/werkmeister-mcp/src/ahp_host.ts`). Its npm package ships no licence text, so a copy of the one in its repository is kept in `scripts/licenses/agent-host-protocol.txt` |
| ws | 8.23.0 → 8.23.0 | MIT | the WebSocket server behind `/ahp` (`apps/werkmeister-mcp/src/ahp_host.ts`) |

#### All bundled packages

Generated by `pnpm run docs:gen` from `apps/cli/dist/THIRD-PARTY-LICENSES.txt`; `docs:check` fails when it is out of date.

<!-- generated:third-party-npm -->

134 packages: MIT 120, ISC 10, BSD-2-Clause 2, BSD-3-Clause 2.

<details><summary>Every bundled package</summary>

| Package | Version | SPDX |
| --- | --- | --- |
| `@hono/node-server` | 2.0.12 | MIT |
| `@inquirer/ansi` | 2.0.7 | MIT |
| `@inquirer/checkbox` | 5.2.1 | MIT |
| `@inquirer/confirm` | 6.1.1 | MIT |
| `@inquirer/core` | 11.2.1 | MIT |
| `@inquirer/editor` | 5.2.2 | MIT |
| `@inquirer/external-editor` | 3.0.3 | MIT |
| `@inquirer/figures` | 2.0.7 | MIT |
| `@inquirer/input` | 5.1.2 | MIT |
| `@inquirer/password` | 5.1.1 | MIT |
| `@inquirer/prompts` | 8.5.2 | MIT |
| `@inquirer/select` | 5.2.1 | MIT |
| `@microsoft/agent-host-protocol` | 1.1.0 | MIT |
| `@modelcontextprotocol/ext-apps` | 1.7.4 | MIT |
| `@modelcontextprotocol/sdk` | 1.30.0 | MIT |
| `@pinojs/redact` | 0.4.0 | MIT |
| `a-sync-waterfall` | 1.0.1 | MIT |
| `accepts` | 2.0.0 | MIT |
| `ajv` | 8.20.0 | MIT |
| `ajv-formats` | 3.0.1 | MIT |
| `asap` | 2.0.6 | MIT |
| `atomic-sleep` | 1.0.0 | MIT |
| `bl` | 4.1.0 | MIT |
| `body-parser` | 2.3.0 | MIT |
| `bytes` | 3.1.2 | MIT |
| `call-bind-apply-helpers` | 1.0.2 | MIT |
| `call-bound` | 1.0.4 | MIT |
| `chardet` | 2.2.0 | MIT |
| `chownr` | 1.1.4 | ISC |
| `cli-width` | 4.1.0 | ISC |
| `commander` | 14.0.3 | MIT |
| `content-disposition` | 1.1.0 | MIT |
| `content-type` | 1.0.5 | MIT |
| `content-type` | 2.0.0 | MIT |
| `cookie` | 0.7.2 | MIT |
| `cookie-signature` | 1.2.2 | MIT |
| `debug` | 4.4.3 | MIT |
| `depd` | 2.0.0 | MIT |
| `dunder-proto` | 1.0.1 | MIT |
| `ee-first` | 1.1.1 | MIT |
| `encodeurl` | 2.0.0 | MIT |
| `end-of-stream` | 1.4.5 | MIT |
| `entities` | 4.5.0 | BSD-2-Clause |
| `es-define-property` | 1.0.1 | MIT |
| `es-errors` | 1.3.0 | MIT |
| `es-object-atoms` | 1.1.2 | MIT |
| `escape-html` | 1.0.3 | MIT |
| `etag` | 1.8.1 | MIT |
| `eventsource-parser` | 3.1.0 | MIT |
| `express` | 5.2.1 | MIT |
| `fast-deep-equal` | 3.1.3 | MIT |
| `fast-string-truncated-width` | 3.0.3 | MIT |
| `fast-string-width` | 3.0.2 | MIT |
| `fast-uri` | 3.1.8 | BSD-3-Clause |
| `fast-wrap-ansi` | 0.2.2 | MIT |
| `finalhandler` | 2.1.1 | MIT |
| `forwarded` | 0.2.0 | MIT |
| `fresh` | 2.0.0 | MIT |
| `fs-constants` | 1.0.0 | MIT |
| `function-bind` | 1.1.2 | MIT |
| `get-intrinsic` | 1.3.0 | MIT |
| `get-proto` | 1.0.1 | MIT |
| `gopd` | 1.2.0 | MIT |
| `has-flag` | 4.0.0 | MIT |
| `has-symbols` | 1.1.0 | MIT |
| `hasown` | 2.0.4 | MIT |
| `hono` | 4.13.12 | MIT |
| `http-errors` | 2.0.1 | MIT |
| `iconv-lite` | 0.7.3 | MIT |
| `inherits` | 2.0.4 | ISC |
| `ipaddr.js` | 1.9.1 | MIT |
| `is-promise` | 4.0.0 | MIT |
| `json-schema-traverse` | 1.0.0 | MIT |
| `jsonc-parser` | 3.3.1 | MIT |
| `linkify-it` | 5.0.2 | MIT |
| `markdown-it` | 14.3.2 | MIT |
| `math-intrinsics` | 1.1.0 | MIT |
| `mdurl` | 2.0.0 | MIT |
| `media-typer` | 1.1.0 | MIT |
| `merge-descriptors` | 2.0.0 | MIT |
| `mime-db` | 1.54.0 | MIT |
| `mime-types` | 3.0.2 | MIT |
| `mkdirp-classic` | 0.5.3 | MIT |
| `ms` | 2.1.3 | MIT |
| `mute-stream` | 3.0.0 | ISC |
| `negotiator` | 1.0.0 | MIT |
| `nunjucks` | 3.2.4 | BSD-2-Clause |
| `object-inspect` | 1.13.4 | MIT |
| `on-exit-leak-free` | 2.1.2 | MIT |
| `on-finished` | 2.4.1 | MIT |
| `once` | 1.4.0 | ISC |
| `parseurl` | 1.3.3 | MIT |
| `path-to-regexp` | 8.4.2 | MIT |
| `pino` | 10.4.0 | MIT |
| `pino-std-serializers` | 7.1.0 | MIT |
| `pkce-challenge` | 5.0.1 | MIT |
| `proxy-addr` | 2.0.7 | MIT |
| `pump` | 3.0.4 | MIT |
| `punycode.js` | 2.3.1 | MIT |
| `qs` | 6.16.0 | BSD-3-Clause |
| `quick-format-unescaped` | 4.0.4 | MIT |
| `range-parser` | 1.3.0 | MIT |
| `raw-body` | 3.0.2 | MIT |
| `readable-stream` | 3.6.2 | MIT |
| `router` | 2.2.0 | MIT |
| `safe-buffer` | 5.2.1 | MIT |
| `safe-stable-stringify` | 2.5.0 | MIT |
| `safer-buffer` | 2.1.2 | MIT |
| `send` | 1.2.1 | MIT |
| `serve-static` | 2.2.1 | MIT |
| `setprototypeof` | 1.2.0 | ISC |
| `side-channel` | 1.1.1 | MIT |
| `side-channel-list` | 1.0.1 | MIT |
| `side-channel-map` | 1.0.1 | MIT |
| `side-channel-weakmap` | 1.0.2 | MIT |
| `signal-exit` | 4.1.0 | ISC |
| `sonic-boom` | 4.2.1 | MIT |
| `statuses` | 2.0.2 | MIT |
| `string_decoder` | 1.3.0 | MIT |
| `supports-color` | 8.1.1 | MIT |
| `tar-fs` | 2.1.5 | MIT |
| `tar-stream` | 2.2.0 | MIT |
| `thread-stream` | 4.2.1 | MIT |
| `toidentifier` | 1.0.1 | MIT |
| `type-is` | 2.1.0 | MIT |
| `uc.micro` | 2.1.0 | MIT |
| `unpipe` | 1.0.0 | MIT |
| `util-deprecate` | 1.0.2 | MIT |
| `vary` | 1.1.2 | MIT |
| `wrappy` | 1.0.2 | ISC |
| `ws` | 8.23.0 | MIT |
| `yaml` | 2.9.0 | ISC |
| `zod` | 4.4.3 | MIT |
| `zod-to-json-schema` | 3.25.2 | ISC |

</details>

<!-- /generated -->

`dockerode` and its tree (`docker-modem`, `ssh2`, `cpu-features`, `@grpc/grpc-js`…) is **not** in the CLI bundle: it is an installed dependency (below).

`react`, `react-dom`, `@rjsf/*` and the `markdown-it` copy in `werkmeister-ui` are **not** in the published package either. They build into `apps/werkmeister-mcp/dist/*.html` and the dashboard, which only exist in a checkout, and `readAppHtml` (`apps/werkmeister-mcp/src/workspace_tools.ts`) only finds them there. Their category is **bundled (checkout builds only)**:

| Package | Version | SPDX | Where used |
|---|---|---|---|
| react, react-dom | ^19.2.8 → 19.2.8 | MIT | `werkmeister-ui` → MCP App HTML, dashboard |
| @rjsf/core, @rjsf/utils, @rjsf/validator-ajv8 | ^5.24.0 → 5.24.13 | Apache-2.0 | config forms in `werkmeister-ui` |
| markdown-it | ^14.3.0 → 14.3.2 | MIT | markdown rendering in `werkmeister-ui` |
| yaml, express, zod, MCP SDK + ext-apps | as above | as above | `apps/werkmeister-dashboard` server |

### VS Code extension (.vsix)

`packages/werkmeister-vscode/esbuild.mjs` inlines `werkmeister-core` and its dependencies into `extension.cjs` (CJS, not minified). The .vsix ships on its own and inside the npm package. Its bundled set, read from the sourcemap, by licence:

- Apache-2.0: dockerode 5.0.1, docker-modem 5.0.7, @balena/dockerignore 1.0.2, long 5.3.2
- BSD-3-Clause: protobufjs 7.6.5 and `@protobufjs/*`, bcrypt-pbkdf 1.0.2
- BSD-2-Clause: nunjucks, entities 4.5.0
- ISC: yaml, chownr, once, inherits, wrappy, split-ca
- Unlicense: tweetnacl 0.14.5
- MIT: ssh2 1.17.0, cpu-features 0.0.10, jsonc-parser, markdown-it 14.3.2 (with linkify-it, mdurl, uc.micro and punycode.js), tar-fs, tar-stream and the stream helpers

The build writes `LICENSE`, `NOTICE` and `THIRD-PARTY-LICENSES.txt` into the package root (`packages/werkmeister-vscode/`, gitignored), where vsce picks them up, using the same `scripts/write-licenses.mjs` as `apps/cli`. At 0.31.0 the file holds 47 packages, and vsce stores the root licence as `LICENSE.txt`. `split-ca` declares ISC but publishes no licence text, so its entry is a stub naming its source (`NO_LICENCE_FILE` in the script); any other bundled package without a licence file fails the build.

### Installed at runtime (`apps/cli` dependencies)

| Package | Version | SPDX | Where used |
|---|---|---|---|
| dockerode | ^5.0.1 → 5.0.1 | Apache-2.0 | Docker Engine API: containers, compose reads/stop/logs (`werkmeister-core`). Left external so npm resolves `ssh2`'s optional native `cpu-features` (`apps/cli/esbuild.mjs`) |
| … docker-modem 5.0.7 | | Apache-2.0 | dockerode transport |
| … @grpc/grpc-js 1.14.5, protobufjs | | Apache-2.0, BSD-3-Clause | dockerode's BuildKit session |
| … ssh2 1.17.0, cpu-features 0.0.10 (optional) | | MIT | dockerode's `ssh://` hosts |
| @anthropic-ai/claude-agent-sdk | ^0.3.288 → 0.3.288 | none (Anthropic Commercial Terms) | An `optionalDependency` of the CLI and an optional `peerDependency` (and `devDependency`) of werkmeister-core: questions to Claude (`packages/werkmeister-core/src/harness/claude/`: refine, distillation, `detect --assist`) load it on first use. Pulls a ~240 MB `claude-agent-sdk-<platform>` binary package and peer `@anthropic-ai/sdk` (MIT). See [Terms that need attention](#terms-that-need-attention) |

### Terminal UI spike (`apps/werkmeister-tui`)

A private app that exists only in a checkout: it is not published, and nothing from it is bundled into the CLI or the .vsix.

| Package | Version | SPDX | Where used |
|---|---|---|---|
| @opentui/core, @opentui/react | 0.9.9 | MIT (JS); MIT AND LGPL-2.1-or-later (the `@opentui/core-<platform>` native library) | the terminal renderer and its React binding. See [Terms that need attention](#terms-that-need-attention) |
| react | ^19.2.8 → 19.2.8 | MIT | the UI components |
| bun | ^1.4.5 → 1.4.5 | MIT | the runtime that runs the app and its test. The binary statically links JavaScriptCore (LGPL-2), per Bun's licensing page. Its install script is the one entry in `onlyBuiltDependencies` (`pnpm-workspace.yaml`) |

### Dev and build tooling

| Package | Version | SPDX | Where used |
|---|---|---|---|
| turbo | ^2.5.0 → 2.10.6 | MIT | task runner (root) |
| @changesets/cli | ^2.27.0 → 2.31.1 | MIT | versioning and publish (root, CI release job) |
| @biomejs/biome | 2.5.15 | MIT OR Apache-2.0 | lint/format (root) |
| @tktco/node-actionlint | 1.6.0 | ISC | actionlint v1.7.7 as WASM, on `.github/workflows` (root `lint:workflows`: the gate's lint row and CI) |
| esbuild | ^0.24.0 → 0.24.2 | MIT | CLI and extension bundles |
| vite, vite-plugin-singlefile | ^6.0.0 → 6.4.3, ^2.3.0 → 2.3.3 | MIT | MCP App / dashboard HTML |
| vitest | ^3.0.0 → 3.2.7 | MIT | CLI tests |
| vitepress | ~1.6.4 → 1.6.4 | MIT | the public docs site (`apps/docs-site`) |
| quickpickle | ^1.11.2 → 1.11.2 | MIT | CLI Gherkin/BDD tests (`apps/cli/bdd`) |
| typescript | ^5.7 / ^5.9.3 → 5.9.3 | Apache-2.0 | all workspaces |
| tsx, concurrently, cross-env | → 4.23.1, 9.2.4, 10.1.0 | MIT | dev scripts |
| @vscode/vsce | ^3.2.0 → 3.9.2 | MIT | `vsce package`. Pulls `@vscode/vsce-sign` (Microsoft licence terms) |
| @vscode/test-electron, @vscode/test-cli | ^3.1.0 → 3.1.0, ^0.0.15 | MIT | extension integration tests. They download Microsoft's VS Code build (Microsoft Software License) into `.vscode-test/` |
| @types/* | | MIT | type definitions |

Transitive dev-only licences outside the usual set: Artistic-2.0 (vsce's `istextorbinary` family), WTFPL (`@azu/style-format`), CC-BY-3.0 (`spdx-exceptions`, a data file), BSD-3-Clause reported as `BSD` (`speakingurl`, under vitepress: its legacy `licenses` array), Python-2.0 (`argparse`), BlueOak-1.0.0, 0BSD, CC0-1.0, Unlicense. `jszip` is `MIT OR GPL-3.0-or-later` and is taken as MIT.

## Vendored content

Third-party files copied into the repo: skills shipped in the npm package under `infra/**`, and the docs site's fonts. Each folder carries its licence text; `apps/cli/infra/archetype-skills/README.md` and `apps/cli/infra/skills/README.md` record the upstream commit and local edits.

| Content | Upstream | Licence | Where |
|---|---|---|---|
| vercel-react-best-practices skill | vercel-labs/agent-skills `skills/react-best-practices` | MIT (Vercel) | `apps/cli/infra/archetype-skills/vercel-react-best-practices/`, copied into workspaces whose archetype lists it |
| ponytail and ponytail-review skills | DietrichGebert/ponytail `skills/ponytail`, `skills/ponytail-review` | MIT (DietrichGebert) | `apps/cli/infra/skills/w9r-ponytail/`, `apps/cli/infra/skills/w9r-ponytail-review/`, copied into every workspace |
| Space Grotesk font (variable woff2) | [floriankarsten/space-grotesk](https://github.com/floriankarsten/space-grotesk), its variable woff2 | OFL-1.1 (The Space Grotesk Project Authors) | `apps/docs-site/.vitepress/theme/fonts/`, served by werkmeister.io only, not in the npm package |
| IBM Plex Mono font (Regular, Medium woff2) | [IBM/plex](https://github.com/IBM/plex), Plex Mono's complete woff2 set | OFL-1.1 (IBM Corp.) | `apps/docs-site/.vitepress/theme/fonts/`, served by werkmeister.io only, not in the npm package |

## Required host software

The code checks only Node (via `engines`; the wrapper fails with "could not locate a node runtime") and Telepresence. The other minimums are what the docs and CI use.

| Software | Minimum | SPDX / terms | Used for |
|---|---|---|---|
| Node.js | `>=22` (`engines`): Node 20 has been EOL since 2026-04. The `node-floor` CI job tests on 22; everything else, including the release, runs 24 | MIT | runs `dist/main.js` |
| pnpm | contributors and CI only, via corepack (`packageManager: pnpm@10.34.7`) | MIT | install, `pnpm run build`, `pnpm publish` |
| npm | ships with Node (CI publish needs ≥11.5.1) | Artistic-2.0 | the upload `pnpm publish` hands it, npx bootstrap, users' `npm install -g` |
| Docker Engine | not checked. Reached through dockerode on `DOCKER_HOST` or the context socket | Apache-2.0 (Moby). Docker Desktop is proprietary (Docker Subscription Service Agreement) | every container |
| Docker Compose v2 plugin | not checked ("docker compose not found…" if absent) | Apache-2.0 | `docker compose` for features and shared infra |
| OrbStack (macOS, the default `k8s_context`) | not checked | proprietary (free for personal use, paid commercial licence) | Docker + local k8s on macOS. Any Docker Engine works for containers |
| git | not checked | GPL-2.0-only | worktrees, clone, commit/push, build stamp |
| Claude Code CLI (`claude`) | not checked; setup preflights `claude --version` | proprietary (Anthropic Commercial / Consumer Terms) | `setup` installs the plugins through it. Also used for refine, the Jira fallback and session send/resume |
| bash / sh | system | GPL-3.0-or-later (bash) | the `werkmeister`/`w9r` wrappers, `generate-certs.sh` |
| openssl | system | Apache-2.0 (3.x); macOS ships LibreSSL (OpenSSL/ISC-style) | ingress cert (`bin/generate-certs.sh`), only with a `feature_router` |

## Host commands

Found by grepping for the process helpers: `run([…])`, `runCapture`, `runCmd`, `procRun` and `runner([…])` in `packages/werkmeister-core/src`; `spawn` / `execFile*` in `apps/*`, `packages/werkmeister-vscode/src` and `plugins/werkmeister/hooks`; and the shell scripts under `apps/cli/bin`, `apps/cli/infra` and `bin/`. To refresh the list:

    grep -rnoE '(run|runCapture|runCmd|procRun|runner|spawn|execFile|execFileSync)\(\s*\[?\s*"[a-z][a-z0-9_.-]*' apps packages plugins --include='*.ts' --include='*.tsx' --include='*.mjs' --exclude-dir=node_modules --exclude-dir=dist

| Command | Category | Where (main call sites) | SPDX / terms |
|---|---|---|---|
| git | required | `werkmeister-core/src/sandbox.ts`, `werkmeister-core/src/{worktrees,gate_*,pr_*,git_hooks,graduate,standards,standards_pr,workspace_init,machine_setup}.ts`, `apps/cli/esbuild.mjs`, `build_freshness.ts` | GPL-2.0-only |
| docker (`docker compose`) | required | `werkmeister-core/src/{compose,compose_infra,lifecycle,gate_*,pr_rebase,pr_regenerate,docker,caddy,infra}.ts` | Apache-2.0 |
| node, npm, npx | required | `web_servers.ts` (`node`; `pnpm run build` in a checkout), wrapper npx bootstrap, `test_run.ts` (`npx playwright`), `scaffold.ts` (`npx @upstash/context7-mcp` in generated MCP config) | MIT, Artistic-2.0 |
| claude | required for setup | `harness/claude/cli.ts` (`CLAUDE_BIN` override), `harness/claude/session.ts`, `machine_setup.ts` | proprietary (Anthropic) |
| sh / bash | required | wrappers, `machine_setup.ts` (`bash generate-certs.sh`), `plugins/werkmeister/hooks/register.tsx` | GPL-3.0-or-later |
| openssl | feature | `apps/cli/bin/generate-certs.sh` | Apache-2.0 |
| sudo | feature | `generate-certs.sh` (trust cert, `/etc/hosts`); Telepresence | ISC |
| security (macOS) | feature | `infra.ts` (corporate CA), `generate-certs.sh` (`add-trusted-cert`) | Apple macOS component |
| osascript (macOS) | feature | `sandbox.ts` (resume Claude in Terminal) | Apple macOS component |
| tmux (not macOS) | feature | `sandbox.ts` (resume Claude, follow logs, a wave's session starts) | ISC |
| systemd-run (Linux) | feature | `sandbox.ts` (gives tmux its own scope when the systemd-managed daemon starts it) | LGPL-2.1-or-later |
| pgrep (macOS) | feature | `sandbox.ts` (is VS Code running, before a wave's session opens there) | Apple macOS component |
| open / xdg-open | feature | `sandbox.ts` (a wave's session starts), `apps/werkmeister-mcp/src/workspace_tools.ts`, `apps/werkmeister-dashboard/src/lib/localhost-form.ts`, `register.tsx` | Apple / xdg-utils (MIT) |
| lsof | feature, best effort | `web_servers.ts`, `terminal_sessions.ts` | lsof licence (BSD-style) |
| ps | feature | `terminal_sessions.ts` (close-out lists `claude` sessions) | system |
| kubectl | optional | `k8s.ts`, `sandbox.ts`, `fragment_detect/kustomize.ts`; also inside the k8s-forwards image | Apache-2.0 |
| helm | optional (`detect`) | `fragment_detect/helm.ts`; chart skipped when it fails | Apache-2.0 |
| gh | optional | `pr_*.ts`, `gate_git.ts`, `standards_pr.ts`, `sandbox.ts`, `issue_trackers/github.ts`, `machine_setup.ts` (`WERKMEISTER_GH_BIN` override) | MIT |
| telepresence | optional | `telepresence.ts`, `machine_setup.ts` | Apache-2.0 (OSS client) |
| brew | optional | `machine_setup.ts` (Telepresence install) | BSD-2-Clause |
| launchctl / crontab | optional | `machine_setup.ts` (`pr watch` scheduler) | Apple macOS component / system cron |
| code | optional | `machine_setup.ts` (`--install-extension`), `sandbox.ts` (open workspace) | Microsoft Software License (VS Code); MIT (Code - OSS) |
| safaridriver | optional | `safari.ts` (`/usr/bin/safaridriver`) | Apple macOS component |
| Chrome / Chromium / Brave / Edge | optional | `browser.ts` (`CHROME_BIN`, `overrides.browser_path`, `overrides.browser`) | proprietary (Chrome, Edge); BSD-3-Clause (Chromium); MPL-2.0 (Brave) |
| werkmeister | — | spawned by the VS Code extension (`commands.ts`, through the `werkmeister` wrapper) and the plugin's `.mcp.json` | Apache-2.0 |

## Container images

An image's licence covers its contents (base OS packages and the tool) and can differ from the tool's own licence. Contents marked † were read from the pinned image with `apk list -I` or the OCI `licenses` label.

| Image | Category | Where | Tool licence | Image contents licence |
|---|---|---|---|---|
| `caddy:2-alpine` (2.11.4 at time of writing) | required (shared infra) | `apps/cli/infra/compose/shared-infra.yml` | Apache-2.0 | label `Apache-2.0`†; Alpine base: musl MIT, busybox GPL-2.0-only, others mixed |
| `w9r-k8s-forwards` (built `FROM alpine:3.21@sha256:48b0…`) | optional (k8s-forwards) | `apps/cli/infra/compose/k8s-port-forward/Dockerfile` | — (Werkmeister's entrypoint, Apache-2.0) | kubectl 1.31.5 Apache-2.0, bash 5.2.37 GPL-3.0-or-later, netcat-openbsd BSD-3-Clause, redis 7.2.11 BSD-3-Clause (`redis-cli`), postgresql17-client PostgreSQL, busybox GPL-2.0-only, musl MIT† |
| `jaegertracing/all-in-one@sha256:ab6f…` (pinned from `latest`) | optional (observability, off by default) | `shared-infra.yml` | Apache-2.0 | Apache-2.0 Go binary; base layers not inspected |
| `redis/redisinsight@sha256:aa21…` (pinned from `latest`) | optional (observability, off by default) | `shared-infra.yml` | **SSPL-1.0** (`/usr/src/app/redisinsight/LICENSE`†) | SSPL-1.0 app; base layers not inspected |
| `node:22` (feature default) / your `image:` | required per feature | `apps/cli/infra/templates/docker-compose.feature.yml.njk` | MIT (Node.js) | Docker Official Image on Debian: mixed (GPL, LGPL, MIT, …) |
| `node:22` + xvfb, xauth, GTK 3, NSS, … | dev-only | `packages/werkmeister-vscode/Dockerfile` | MIT (Node.js) | Debian packages: xvfb MIT/X11, GTK LGPL-2.1-or-later, NSS MPL-2.0, others mixed |
| Static docker 27.5.1, compose v2.32.4, kubectl v1.31.4 (downloaded into a tools volume) | dev-only (the werkmeister repo's own services) | `apps/cli/infra/compose/scripts/werkmeister-install-startup.sh` | Apache-2.0 ×3 | — |
| `alpine:3` (`detect` fallback guess) | — | `fragment_detect/precedence.ts` | — | Alpine: mixed |
| `alpine:3` (Docker VM load probe; `machine setup` pulls it on macOS and Windows) | optional (the scheduler reads the VM's load with it) | `packages/werkmeister-core/src/scheduler_state.ts` | — | Alpine: mixed |

Werkmeister pulls or builds these on the person's machine and doesn't redistribute them.

## Optional integrations

Werkmeister runs without each of these. The person turns one on.

| Integration | Enables | How to turn it on | When it's missing | Licence / terms |
|---|---|---|---|---|
| Jira (REST) | fast issue reads and updates, `issue create`, status moves | a Jira project (`werkmeister project add`, or `machine setup` section 5): its `https` Atlassian Cloud site and email in `~/.werkmeister/config.yaml`, one `JIRA_API_TOKEN_<SITE>` per site in `~/.werkmeister/secrets.env` | commands on that project fail with a message naming the project, the site and `werkmeister project add`. There is no Atlassian MCP fallback. `infra connect` and `setup --check` report the sign-in per project | Atlassian Cloud Terms of Service |
| GitHub Issues | tracker with `owner/repo#n` refs | a GitHub project (`werkmeister project add --github-org <org>`; `org`, `repos`, or neither), the registry repos cloned under `paths.repos_root` (each one's `origin` names its owner), plus an authenticated `gh` | "not signed in" → `gh auth login`; "can't read `<repo>`" → `gh auth refresh -s repo`. A failed view returns no issue | GitHub Terms of Service |
| `gh` CLI | `pr open` / `status` / `watch` / `adopt`, PR review, listing and creating the workspace repo in setup | install and `gh auth login`. `WERKMEISTER_GH_BIN` overrides the binary | per-PR "gh pr view failed — …". `adopt` errors. Setup marks it optional | MIT (CLI); GitHub Terms of Service |
| kubectl + a cluster (k8s-forwards) | cluster services forwarded onto the Docker network | `k8s_context` in `~/.werkmeister/services.local.yaml` (default `orbstack`), then `werkmeister infra connect` | "Could not generate kubeconfig: …"; everything local still runs | Apache-2.0 (kubectl); the cluster's own terms |
| Telepresence | `werkmeister infra intercept` | setup step "Install/upgrade the OSS client via Homebrew" (`telepresenceio/telepresence/telepresence-oss`), then `bin/setup-telepresence-cluster.sh` once per cluster | setup ok "not installed (needed only for `werkmeister infra intercept`)". Below `MIN_VERSION` 2.30.0, `intercept` refuses. `down` skips it | Apache-2.0 |
| Claude Code plugin (`plugins/werkmeister`): skills, `werkmeister internal mcp` server, Workspaces pane mod | in-session tools, the Workspaces pane | `werkmeister machine setup` installs it via `claude plugin`. The pane finds core through `WERKMEISTER_CORE_PATH` or `command -v werkmeister` | the CLI works alone. Without a UI build, App tools return text | Apache-2.0 (ours); Claude Code under Anthropic terms |
| Claude Desktop | MCP App UI in Desktop | manual `claude_desktop_config.json` entry (`plugins/werkmeister/README.md`) | hosts without App support get markdown | Anthropic Consumer / Commercial Terms |
| VS Code + extension | workspace and intercept tree view | setup prompt → `code --install-extension <bundled .vsix>` | "`code` not on PATH — skipped". A checkout bundles no .vsix | extension Apache-2.0; VS Code Microsoft Software License (Code - OSS MIT); `redhat.vscode-yaml` MIT for schema mapping |
| `pr watch` scheduler | resumes sessions when a PR merges, ships or closes, or when an open PR fails a check, gets a review or conflicts | `werkmeister pr watch --install` or the setup prompt. macOS: launchd `com.werkmeister.pr-watch`. Elsewhere: a crontab line every 600s | not installed is fine. "launchctl bootstrap failed" / "crontab not found" when installing | Apple macOS component; cron (system) |
| Jaeger + Redis Insight | tracing UI and OTLP endpoints (16686/4317/4318); Redis UI (5540) | `infra.profiles: [jaeger, redisinsight]` (either or both) in `~/.werkmeister/config.yaml`, then `werkmeister infra connect`. `COMPOSE_PROFILES=redisinsight werkmeister connect` for a one-off. Containers started before it was opt-in keep running until `werkmeister infra down` | not started. `connect` prints which are off and how to enable them. A service exporting OTLP to `jaeger:4317` logs export errors | Apache-2.0; **SSPL-1.0** |
| Playwright + Chromium | `werkmeister feature test` | a `playwright.config` in the workspace or repo. Setup installs Chromium for `playwright@1.63.0` via npx | `test` exits non-zero and lists each service's test command | Apache-2.0 (Playwright); BSD-3-Clause (Chromium) |
| Browser for `werkmeister feature open` | a feature-tagged browser window | `overrides.browser` (default chrome), `overrides.browser_path`, `CHROME_BIN`; Safari needs `safaridriver --enable` | "Browser not found at …"; Firefox is refused as not Chromium | see Host commands |
| Homebrew | Telepresence install | installed by the person | "Homebrew not found — …" | BSD-2-Clause |
| Slack | dashboard "Request review" | `WERKMEISTER_REVIEW_SLACK_TOKEN`, `WERKMEISTER_REVIEW_SLACK_CHANNEL` | "Slack is not configured…" | Slack Terms of Service |
| Context7 MCP | docs MCP server in generated workspaces | archetype `mcp_servers` (`CONTEXT7_API_KEY`) | not configured | MIT (`@upstash/context7-mcp`); Upstash terms for the API |
| Chrome DevTools MCP | React component inspection for agents, in repos that opt in | an archetype of the repo's own with `mcp_servers: [chrome-devtools-react]` (`docs/registry-fragments.md`), run through npx. The app itself adds `react-devtools-cdt-mcp` | not configured | BSD-3-Clause (`chrome-devtools-mcp`); MIT (`react-devtools-cdt-mcp`) |
| Graphify MCP | code-graph answers in three plugin skills: symbols, callers and tests in `triage`, the overlap check in `next-wave`, and all of `standards-coverage` | the person connects the Graphify MCP in Claude Code under their own Graphify account and has the repo indexed there | `triage` and `next-wave` skip the graph steps and use the repo's files and `git grep`. `standards-coverage` says it needs Graphify and writes no report | Graphify Terms of Service (hosted service, proprietary). Graphify's open-source code is Apache-2.0 (MIT before v0.9.25); Werkmeister bundles none of it |

## Terms that need attention

| Item | Finding | Recommendation |
|---|---|---|
| `@anthropic-ai/claude-agent-sdk` | Not an OSI licence: "SEE LICENSE IN README.md" → Anthropic Commercial Terms. The platform package says "© Anthropic PBC. All rights reserved". Werkmeister doesn't redistribute it: esbuild keeps it external, and the user's npm fetches it from the registry under Anthropic's terms | Never bundle it. It is an `optionalDependency` of the CLI (refine, distillation and `detect --assist` need it when they ask Claude), so `--omit=optional` installs without it; werkmeister-core only names it as an optional peer |
| Redis Insight image | SSPL-1.0, not OSI. Pulled, not redistributed. SSPL's obligations bite when you offer the software as a service, which local use doesn't do. It is opt-in, so it never starts for everyone | Done: off by default behind a compose profile |
| Graphify MCP (hosted) | A proprietary service under Graphify's Terms of Service, not an open-source licence. Werkmeister ships no Graphify code: the skills only name its MCP tools, so its terms bind the person who connects it, not Werkmeister's licence. An indexed repo's code is held on Graphify's servers | Fine while it stays opt-in and unbundled. `standards-coverage` is the one skill that can't run without it. Read the terms again before a CLI command depends on Graphify or any Graphify code is bundled |
| `split-ca` in the .vsix | ISC by its `package.json`, but neither the npm package nor its repository carries a licence text, so the .vsix can only name it | It comes in through `docker-modem`. Ask upstream to add the text, or drop the dependency |
| OrbStack, Docker Desktop, Claude Code, Claude Desktop, VS Code (Microsoft build), Chrome | proprietary host software the person installs under its own terms | Fine. Werkmeister neither bundles nor requires the proprietary editions: any Docker Engine works, and Code - OSS / Chromium work where the code allows a path |
| `@opentui/core-<platform>` | `MIT AND LGPL-2.1-or-later`: `libopentui` statically links an unmodified, decode-only FFmpeg (LGPL-2.1-or-later; GPL and nonfree parts disabled), with its source and build script named in the package's `FFMPEG-SOURCE.md`. Werkmeister doesn't redistribute it: `apps/werkmeister-tui` is private and npm fetches the binary | Fine while the app stays unpublished and unbundled. Listed in `REVIEWED`. Shipping the binary inside a Werkmeister package would bring LGPL's notice and relinking terms with it: review again before that |
| `@vscode/vsce-sign` | Microsoft licence terms (use only with Visual Studio products). dev-only | Fine for packaging the extension. Listed in `REVIEWED` |
| `@vscode/test-electron` | downloads Microsoft's VS Code build for tests | Fine for CI and local tests. Don't redistribute `.vscode-test/` |
| WTFPL, CC-BY-3.0 (dev-only transitives) | not OSI, but permissive | Fine. Named in `REVIEWED` so a new non-OSI package still gets read by hand |

None of the bundled npm packages ships an Apache `NOTICE` file, so Werkmeister's [NOTICE](../NOTICE) only needs to name them and point at the licence texts.

## Checking npm licences

`pnpm run licenses` runs `scripts/check-licenses.mjs` (after its unit test). It runs in CI right after `pnpm install`, and it fails when any installed package has a licence outside the allowlist.

**Why this approach:** it reads `pnpm licenses list --json`, which pnpm builds from each installed package's own `package.json` (legacy `licenses` arrays included). It adds no dependency (`license-checker` is unmaintained), and fails CI the moment a dependency change lands. `pnpm-lock.yaml` carries no licences, so unlike the old `package-lock.json` reader it only sees what this platform installed: another platform's optional binaries (`@esbuild/darwin-arm64` and the like) aren't listed. Each is a twin of a listed package with the same terms; if one ever differs, run the check with pnpm's `supportedArchitectures` set to every platform. <!-- docs-check: ignore -->

**Policy:** `ALLOWED` lists permissive SPDX ids (OSI-approved, plus CC0-1.0). An `OR` expression passes if any branch is allowed, and an `AND` expression only if every term is. Anything else needs an entry in `REVIEWED`: the package name (platform packages `name-<platform>` match it) and why its terms are acceptable.

**When it fails:** read the package's terms. Then either add the SPDX id to `ALLOWED` (only for a permissive, OSI-approved licence) or add the package to `REVIEWED` with the reason, and update the tables above.

## How NOTICE was checked

Last done by hand at 0.22.0. To repeat it: build `apps/cli` (`npm run build`), run `npm pack --dry-run`, and compare three lists. The packages named in the `dist/*.js.map` sourcemaps (`sources` paths under `node_modules/`), the entries in `dist/THIRD-PARTY-LICENSES.txt`, and the licences NOTICE names (MIT, ISC, BSD-2-Clause, BSD-3-Clause) all agree. The tarball carries `dist/LICENSE`, `dist/NOTICE` and `dist/THIRD-PARTY-LICENSES.txt`, and the `/*!` banners are still in `dist/mcp.js`. <!-- docs-check: ignore -->
