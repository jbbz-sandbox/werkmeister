# Werkmeister Workspaces (VS Code extension)

A side view of wrapping cards over werkmeister: every workspace under
`paths.workspaces_root`, its container state, its Telepresence intercepts, and
the `werkmeister` CLI lifecycle — without leaving the editor.

A consumer of `packages/werkmeister-core`, alongside the `werkmeister-mcp`
server and the dashboard. Unlike the dashboard it imports werkmeister-core directly: the extension host
is plain Node, so there is no HTTP or stdio hop.

## How it works

**Reads** — three werkmeister-core calls, whose cost is flat regardless of workspace count:

| Data | Call |
|---|---|
| Names, paths, issue IDs, labels | `listWorkspaces()` |
| State, slot, ports, per-service health | `getWorkspaceStatuses()` — one `docker ps -a` sweep |
| Per-service intercept state | `getIntercepts()` — in process, what `werkmeister feature status --intercepts --json` prints |

The state comes from the daemon's event stream (`GET /api/events/stream`): a snapshot, then only the
workspace that changed, within 2 s. While the stream is down the view polls every 15 s instead and
says so under the strip. Both run **only while the view is visible**.

**Review commits** (SW-1642) reads the workspace's code worktrees with local `git log` and
`git cat-file`. Every 5 s, while the view is visible, it checks the size and time of each worktree's
`logs/HEAD`, and runs `git log` only where that changed (SW-1749). It also runs when the view is shown and when a review opens;
`git cat-file` runs when a diff is shown. Its diffs use a read-only `werkmeister-review:` file scheme; the checkboxes are
kept in VS Code's global state.

**Writes** — every mutating command runs the CLI in a `vscode.Terminal` with
`cwd` set to the workspace directory. One terminal per directory, named
`werkmeister <workspace>` and reused once its previous command has ended. The extension never spawns
`werkmeister` itself except for `werkmeister feature open`, which blocks for the lifetime of the
browser window it launches.

## Configuration

Normally none: werkmeister-core resolves paths from `WERKMEISTER_*` env vars and falls back
to `~/.werkmeister/config.yaml`, which `werkmeister machine config` maintains.

| Setting | Use when |
|---|---|
| `sandbox.binPath` | You have a non-standard checkout and want to name the `werkmeister` wrapper directly |
| `sandbox.root` | Same, but naming the checkout directory that contains it |

## Tests

```bash
pnpm test             # pure logic + the package.json menu clauses, ~100ms, no VS Code
pnpm run test:integration  # a real extension host (downloads a VS Code build on first run)
```

`src/menus.test.mjs` feeds real `buildTree` nodes into the real `when` clauses
from `package.json`, which is the one place the two can drift apart silently.
The integration suite covers what only a host can answer — command registration
and terminal naming. What neither can reach is in [MANUAL-CHECKLIST.md](https://github.com/jbbz-sandbox/werkmeister/blob/main/packages/werkmeister-vscode/MANUAL-CHECKLIST.md).

## Install

`werkmeister machine setup` installs it (section 8): the published CLI package ships the
`.vsix`, at the CLI's version. A CLI run from a checkout (`./werkmeister` or
`npm link` in `apps/cli`) has no `.vsix`, so `setup` skips it. Build and install
it yourself from this directory:

```bash
pnpm run install:local
```

It builds, packages and runs `code --install-extension … --force`, which replaces an
installed copy, even one at the same version. Reload VS Code windows to pick it up.

## Not included

Repos + PR state, a status bar item, the Claude session `waiting` signal, a
shared-infra node, and token usage — all available in werkmeister-core payload and
additive later.
