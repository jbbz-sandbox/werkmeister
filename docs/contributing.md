# Contributing

How to build Werkmeister from source, work on its Claude Code plugin, and run the checks CI runs. To use Werkmeister, start at the [Quick Start](quick-start.md) instead.

## Build from source

```bash
git clone https://github.com/jbbz-sandbox/werkmeister.git
cd werkmeister

# pnpm via corepack, at the version package.json pins
corepack enable
pnpm install
pnpm turbo run build --filter=werkmeister

# apps/cli/werkmeister resolves a node runtime (WERKMEISTER_NODE -> PATH -> newest nvm)
# and execs apps/cli/dist/main.js.
apps/cli/werkmeister --help
```

To run your machine on the checkout (the global CLI, the plugin, the VS Code extension and the daemon), run `/install-from-repo` in a Claude Code session in the clone, or follow [Install from a clone](../README.md#install-from-a-clone).

After the first build, `apps/cli/werkmeister` is self-contained. Rebuild (`pnpm turbo run build --filter=werkmeister`) after pulling changes to `apps/cli/src/`.

Docs pages name commands, flags, paths and MCP tools the code must still have; `pnpm run docs:check` fails when one drifts, and `pnpm run docs:gen` rewrites the generated regions. See [docs-sync.md](docs-sync.md). How to write a page: [Writing docs](docs-style.md).

## The Claude Code plugin from a checkout

The plugin lives in [`plugins/werkmeister`](../plugins/werkmeister). To load it from a checkout instead of the marketplace, either add the checkout as a marketplace:

```
/plugin marketplace add /path/to/werkmeister
/plugin install werkmeister@werkmeister
```

or set `CLAUDE_CODE_PLUGIN_DIRS` to `plugins/werkmeister` in the `env` block of `~/.claude/settings.json`. `plugins/werkmeister/skills/install-check/check.sh --fix` keeps that link healthy.

**UI build.** Run `cd apps/werkmeister-dashboard && pnpm run build` once. It builds the `ui://` HTML, the browser form and the localhost dashboard that `werkmeister internal mcp` serves. Without it the server still runs, and its App tools fall back to text. The workspace form, with its "Refine with Claude" and issue fetch, lives in [`apps/werkmeister-dashboard`](../apps/werkmeister-dashboard); refine uses the local `claude` CLI.

### Checks

Validate changes before committing:

```
claude plugin validate ./plugins/werkmeister
claude plugin validate .   # validates the marketplace manifest
```

The full check, from the repo root after `corepack pnpm install` (or `pnpm check` inside `plugins/werkmeister`):

```
pnpm --filter werkmeister-plugin check
```

It regenerates the gitignored `.claude-plugin/types/` that `tsc` reads, then runs `tsc -p . --noEmit`, `claude plugin validate .` and `claude plugin test .`. The types are Claude Code's, so `plugins/werkmeister/scripts/gen-types.mjs` has the `claude` on your PATH write them, by loading the folder as a plugin under a throwaway HOME with no login: no API call, and the types always match your installed Claude Code. CI runs the same `typecheck` and `test` scripts through turbo, against the Claude Code version pinned in `.github/workflows/ci.yml`.

A plugin test that needs longer than the engine's 5 s default sets it per test: `test(name, { timeoutMs: 30_000 }, body)`, imported from `claude-code/testing`. The option is `timeoutMs`; a `timeout` key is silently ignored and the 5 s default stays. `plugins/werkmeister/hooks/register.test.ts` wraps `test` to give every case 30 s.

### How the mods work

All three mods are registered in [`plugins/werkmeister/hooks/register.tsx`](../plugins/werkmeister/hooks/register.tsx).

- **Install check.** When an interactive session starts in the workspaces root (`paths.workspaces_root`), and in no other folder, it runs `skills/install-check/check.sh --fix` (`runInstallCheck`). It is silent when the install is clean or there is no checkout, and logs drift to the transcript. After a repair it toasts a restart notice and refuses the next *typed* prompt once, because the session already loaded the old MCP server and skills. Messages from other sessions, background notifications, slash commands and headless sessions are never refused. `werkmeister machine setup` removes the hand-copied `~/.claude` hooks this replaced.
- **Workspace band.** It shares the card's lines with the pane (`cardInfo`) and polls on its own timers, slower than the pane (rows 15 s, PRs 5 min, resources 60 s), since every workspace session runs one. Outside a workspace it draws nothing and reads nothing.
- **`/workspaces` pane.** Cards are drawn from the shared display model: `hooks/display-model.ts` is generated from `packages/werkmeister-ui`'s by `packages/werkmeister-ui/scripts/sync-pane-copy.mjs`, which the werkmeister-ui build runs; `packages/werkmeister-ui/test/pane-copy.test.mjs` fails when the committed copy drifts. The layout follows [ui-spec.md](ui-spec.md) and `docs/design/workspace-card/design/Pane View.dc.html`.
  - Up, Stop, Pause, Resume, Restart and Down run werkmeister-core in a `node` child: the desktop's auto mode refuses a plugin's call to its own MCP server, but not a host process.
  - Close out and Abandon archive every desktop session whose cwd is in the workspace (`ccd_session_mgmt` `archive_session`; a refused one is reported as left open). The same archive runs after a successful `close-out` MCP tool call through a `tool.call` hook, since that server can't reach the app's session tools.
  - ＋ New session opens `claude://code/new?folder=…`, the link the app's Finder service uses. ⇆ Open beside splits only sessions this one started; for any other it opens the session's own link and toasts how to split it from the sidebar. 📌 Pin uses `ccd_sidebar` `set_pinned`, and a session that starts inside a workspace files itself under a `Feature Workspaces` sidebar group, when one exists and the session is in no group (`ccd_sidebar` `move_sessions`).
  - Probe findings (2026-10-09): `change_directory` from a plugin call works after the person approves the folder. A `claude://` link in a pane does not focus the session, since the desktop pane draws nothing for it. The fallback is a Jump button that calls `ccd_window` `open_session_in`, which only focuses sessions this one started; otherwise it toasts the title to open from the sidebar.

### Code standards (`w9r-*`) are not in the plugin

The `w9r-implement` / `w9r-research` entry skills and the `w9r-*-standard` code standards are projected into each workspace's `.claude/skills/` by `werkmeister workspace init`. Entry-skill sources live in [`apps/cli/infra/skills/`](../apps/cli/infra/skills), and the standards are rendered at the same step from the tree `overrides.standards_dir` points at (e.g. a [jbbz-sandbox/sandbox-standards](https://github.com/jbbz-sandbox/sandbox-standards) checkout), which `werkmeister standards check` validates. <!-- name-check: ignore -->

## Measuring test CPU

To check whether a change makes the gate cheaper, measure in this workspace's werkmeister-core container (`werkmeister feature up --service werkmeister-core`). Each script reads the container's CPU time from the cgroup's `cpu.stat` `usage_usec`. Before it measures, it waits while the Docker VM is busier than `ROW_LOAD_LIMIT` cores (default 1.0). If the VM is still busy after `ROW_LOAD_WAIT` seconds (default 600), it exits 75 without measuring. The scripts never pause other workspaces: when a run keeps being refused, you decide whether to pause any.

| Question | Command | Prints |
|---|---|---|
| What does the whole gate row cost? | `docker exec -w /app <feature>-werkmeister-core sh scripts/measure-row.sh -w <ws> -o <dir>` ([`measure-row.sh`](../scripts/measure-row.sh)) | wall, CPU-s, CPU samples every 5 s, test counts, other workspaces' CPU-s |
| What does each suite cost? | `docker exec -w /app <feature>-werkmeister-core sh scripts/measure-test-cpu.sh -w <ws> -o <dir>` ([`measure-test-cpu.sh`](../scripts/measure-test-cpu.sh)) | `suites.tsv`: build, core, cli vitest and bdd, mcp, plugin validate/test/install-check |
| Which test files cost the most? | the same with `-f core` or `-f cli` | `files-core.tsv` / `files-cli.tsv`: each file run alone |
| Did my change make it cheaper? | `sh scripts/ab-row.sh -o <dir> -n 3 -- <command>` on the host, from the repo worktree ([`ab-row.sh`](../scripts/ab-row.sh)) | runs on the base (A) and your branch (B), alternating, then the median wall and CPU-s of each side |

`<feature>` is `feature:` in the workspace's `.werkmeister/workspace.yml`, `<ws>` the workspace folder's full path, and `<dir>` a path inside it whose parent exists. Each TSV row is `suite file rc wall_s cpu_s others_s`, where `others_s` is the CPU other workspaces used during that row; a high value means the row is noisy. A per-file run gives every file its own process, so the files' totals rank files but don't add up to the suite: the core suite runs the files in `packages/werkmeister-core/test/shared-process.list` in one process.

A single run can be about 30 % off when other workspaces load the host, so compare a change by its `ab-row.sh` medians, with at least 3 pairs. `ab-row.sh` reruns a run in which other workspaces used more than `ROW_OTHERS_LIMIT` CPU-s (default 30). For example, `-- pnpm --filter werkmeister-core test` compares the core suite, and `-- sh -c 'cd packages/werkmeister-core && node --test test/a.test.mjs test/b.test.mjs'` compares a set of files.

## Docs screenshots

Every screenshot in the docs shows demo data. To make them, run `scripts/docs-demo-home.sh [features root]`: it seeds three demo workspaces in a throwaway home and prints the env to export before starting the dashboard. The Claude Code pane has its own: `node plugins/werkmeister/scripts/render-pane.mjs docs/images/uis/claude-code-pane.png` draws the pane from the same three demo workspaces with no Claude session and no daemon. It needs the `claude` CLI on PATH, not a login.

### Retaking the screenshots

Follow this and a refresh needs no retakes for size, width, theme or browser chrome.

- Render the dashboard in headless Chrome (Playwright's `chrome-headless-shell`) with `--window-size=640,1500 --force-device-scale-factor=2`, light theme. That gives a full-page image 1280 px wide, around 300 KB.
- Every image in the docs is 1280 px wide and under 400 KB.
- The home page hero is a drawing, not a screenshot: `apps/docs-site/.vitepress/theme/CraneHero.vue`, drawn from the site theme tokens (`docs/design/site-theme/tokens.css`). `dashboard.png` appears on the Dashboard page.
- To resample a capture to 1280 px, render it in an `<img>` through the same headless Chrome. Do not re-encode it with `sips`: that made a PNG larger (412 KB to 427 KB), and no PNG optimizer is installed.
- The pane render's `.png` needs Chrome. It takes `CHROME` if set, else Playwright's chrome-headless-shell from `PLAYWRIGHT_BROWSERS_PATH`, else from the Playwright cache in your real home (`~/Library/Caches/ms-playwright` or `~/.cache/ms-playwright`), even under a workspace's `.werkmeister/bin/with-temp-home`, whose temporary HOME would hide it. Its `.ans` writes the same pane as ANSI text anywhere.
- A PR that changes what the Claude Code pane draws re-renders `claude-code-pane.png` in the same PR, with the `render-pane.mjs` command above. The werkmeister-core container has no Chrome, so render it on the host.
- Never screenshot a live session that lists real workspaces. Capture only the demo seed above.
