---
name: install-check
description: Use when checking or fixing whether the global werkmeister CLI (or w9r), its MCP server or the werkmeister Claude Code plugin runs from the werkmeister repo checkout - "is the global werkmeister from the repo", "werkmeister drift", werkmeister MCP tools acting like an old version, after `npm i -g werkmeister` or `npx werkmeister setup`, or a repo change that doesn't show up in the CLI; and at the start of the next wave, from the root session only (never from a feature workspace), to bring the dev link up to main ("upgrade the global werkmeister", "pull and rebuild"), or to merge a PR through the merge queue.
---

# Werkmeister install check

The global `werkmeister`/`w9r` CLI, the plugin's MCP server (which runs `werkmeister` from PATH) and the Claude Code plugin should all come from the repo checkout (`$WERKMEISTER_REPO`, else the folder two levels above `paths.werkmeister_root` in `~/.werkmeister/config.yaml`, else `~/repos/werkmeister`). Anything else is drift.

## Run

```bash
bash "${CLAUDE_PLUGIN_ROOT}/skills/install-check/check.sh"         # report only, exits 1 on drift
bash "${CLAUDE_PLUGIN_ROOT}/skills/install-check/check.sh" --fix   # repair, then run it again to confirm
bash "${CLAUDE_PLUGIN_ROOT}/skills/install-check/check.sh" --pull  # fast-forward main, --fix, build every package, reinstall a stale VS Code extension, registry sync, daemon restart
```

`--pull` rebuilds the CLI and syncs the registry, which changes contracts under running workspaces: run it only at the start of the next wave, from the root session. Inside a feature workspace (a `.werkmeister/workspace.yml` above the cwd) it refuses and exits 2; the read-only check and `--fix` still run there.

Run the check first and show the person its output. If it finds drift, ask before running `--fix`, then run the check again, and report the final `RESULT` line. A stale dist while a wave runs waits for the next wave's `--pull`: `--fix` would rebuild the CLI under the running workspaces.

## What it checks and fixes

| Check | `--fix` does |
|---|---|
| The checkout is on `main` (SW-974). Off it, the `DRIFT` line names the branch and its commits not on `origin/main`, or says it is already on `origin/main` (squash-merged) | reports only: no fetch, no branch switch |
| `werkmeister`, `w9r` on PATH resolve into `apps/cli` | `npm rm -g werkmeister && npm link` in `apps/cli` |
| `dist/main.js` is newer than `apps/cli/src` and `packages/*/src` | `corepack pnpm install --frozen-lockfile && corepack pnpm turbo run build --filter=werkmeister` (turbo builds core first); prints `FIX` only when it succeeds, `ERROR` otherwise |
| `~/.werkmeister/env.sh` `WERKMEISTER_ROOT` is `apps/cli` | reports only: fix `werkmeister_root` in `~/.werkmeister/config.yaml`, then run `werkmeister machine config --write` |
| `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json` includes `plugins/werkmeister` | adds it, and sets `CLAUDE_CODE_PLUGIN_DIR_WATCH=1` |
| No marketplace `werkmeister@…` plugin installed | reports only: `claude plugin uninstall werkmeister` (ask the person first) |
| Plugin `.mcp.json` runs `werkmeister` from PATH | reports only |
| No file in the `src` of `packages/werkmeister-vscode`, or of the `werkmeister-core` and `werkmeister-ui` it bundles, is newer than the `jbbz.werkmeister-vscode-*` installed in `~/.vscode/extensions` or `~/.vscode-server/extensions` (VS Code Remote). Each folder that has it is checked; when neither does, an `OK` line says so | reports only; `--pull` runs `corepack pnpm --filter werkmeister-vscode install:local` (reload the VS Code window after). When `code` isn't usable from the shell (VS Code Remote's works only in VS Code's own terminal), or it updated another folder, an `ERROR` line gives the command to run there |

`--pull` then runs `werkmeister registry sync` (a pull can change a repo's `.werkmeister/services.yaml` fragment) and `werkmeister daemon restart`, so the daemon serves the new build without waiting to go idle. A restart while features wait in the queue can race a queue start (SW-1110). Each prints `OK` or `ERROR`.

`--pull` refuses (exit 2, nothing pulled or built) when the checkout isn't on `main`, has uncommitted changes, or can't fast-forward. Its `PULL` line names the commit it moved from, for rollback.

On a machine without the checkout (no `apps/cli` in the checkout found as above) the script exits 2: there is nothing to compare against.

## After a fix

- An MCP server that is already running keeps the old binary. Tell the person to reconnect it with `/mcp` or restart Claude Code.
- A settings.json change takes effect in the next session.
- `npm i -g werkmeister` and `npx werkmeister setup` overwrite the link. Avoid them on this machine.

## At the start of the next wave (root session only)

The dev link is current when it is built from an up-to-date `main`; this machine doesn't install the npm release (that would overwrite the link). Do this only at the start of the next wave, from the root session: never after a PR merges, mid-wave, or from a feature workspace (`--pull` refuses there).

1. Bring the link up to `main`: `check.sh --pull`. It pulls, installs, runs the full `turbo run build`, reinstalls the VS Code extension if its source changed, syncs the registry, restarts the daemon, and prints `PULL  main <old> -> <new>`. Note `<old>` for rollback. Once the registry syncs, it records the pulled HEAD in `wave.json` beside the machine config (`~/.werkmeister/`, or next to `$WERKMEISTER_CONFIG_FILE`) as the wave's start commit: while the wave runs (a `focus` workspace not yet merged, shipped, abandoned or closed out), `werkmeister issue start` reads a link that contains it as current, however far `origin/main` moves on (SW-1261); once the wave has ended it compares with `origin/main` again (SW-1293).
2. After a release: the Changesets version PR merged and npm shows the version (`npm view werkmeister version`). Releases are daily (the version PR is queued at 06:00 UTC and carries every merge since the last one); force one with `gh workflow run queue-version-pr.yml`. Then `check.sh --pull`, as above; the pull brings the version commit.
3. `werkmeister --version` prints no stale-build warning. Running MCP servers keep the old build: `/mcp` to reconnect them.

## Merging through the merge queue

`main` merges through a merge queue and auto-merge is off, so `gh pr merge` fails, `--auto` included. Use:

```bash
bash "${CLAUDE_PLUGIN_ROOT}/skills/install-check/queue-pr.sh" <pr> [owner/repo]
```

It waits for the PR's checks (a bot-pushed branch lists none at first; that isn't a failure), refuses a PR whose checks failed or whose head moved meanwhile, refuses one with unresolved review threads (`ERROR #N <n> unresolved review threads: <links>`: `main`'s ruleset requires every thread resolved, outdated ones too; the workspace session resolves them with `werkmeister pr thread`), queues it with the GraphQL `enqueuePullRequest` (a PR already in the queue, queued by `pr watch` or a person, is waited on instead: `already queued (position N)`), and waits for `MERGED`. Exit 1 says why it stopped. It merges: run it only when the person asked for that PR to merge.

- One at a time, in order. A merge to `main` force-pushes the Changesets version PR, and a push drops a PR from the queue.
- Don't queue the version PR: `.github/workflows/queue-version-pr.yml` queues it once a day at 06:00 UTC, when its head has a green CI run and the queue is empty (SW-480, SW-582). To release sooner, run `gh workflow run queue-version-pr.yml`. If it sits unqueued with green checks, read that workflow's latest run: it logs why it skipped.
- Run it in the background; a queue run takes minutes.

## Session start hook

The plugin's hooks module (`hooks/register.tsx`, `runInstallCheck`) runs `check.sh` with no flag when an interactive session starts in the workspaces root (`paths.workspaces_root`); in any other folder, and in a headless session (`claude -p`), it does nothing. It only reports: it never links, installs, builds or edits settings, and never refuses a prompt (SW-1544). Clean, or no checkout: silent. Drift: a toast names this skill, and the output goes to the transcript as a dim line. To fix it, run this skill, or `--pull` at the start of the next wave.
