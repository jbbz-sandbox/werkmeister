---
name: install-from-repo
description: Install werkmeister on this machine from this checkout instead of npm and the plugin marketplace - the CLI, the Claude Code plugin, the VS Code extension and the host daemon. Use on "install werkmeister from the repo", "install from source", "use my checkout instead of the marketplace plugin", "switch the npm install to the repo", or "/install-from-repo".
---

# Install werkmeister from this checkout

At the end, the `werkmeister` and `w9r` commands, the Claude Code plugin, the VS Code extension and the host daemon all come from this clone. Go in order: `check.sh --fix` in step 4 sets the plugin folder, and `machine setup` in step 6 skips the marketplace plugin only when it finds that folder.

To use werkmeister without a clone, stop here and point the person at the README's "Install the CLI without a clone". To update or repair an install that already runs from this checkout, use the plugin's `install-check` skill instead.

Run every command from the repo root unless a step says otherwise.

## 1. Check this is the right folder

```bash
git rev-parse --show-toplevel --git-dir --git-common-dir && git status -sb
```

- **Stop** if `--git-dir` and `--git-common-dir` differ, or a `.werkmeister/workspace.yml` sits in a folder above. This is a feature worktree, and it goes away at close-out. Use the main clone.
- **Stop** if the branch isn't `main` or there are uncommitted changes. Ask the person what to do; don't switch or stash for them.
- The install points at this folder for good. If it is somewhere temporary, ask where the clone should live (`~/repos/werkmeister` is the usual place).

## 2. Look at what is there now

Show the person the result before changing anything:

```bash
node -v; git --version; docker compose version; command -v corepack pnpm code claude
command -v werkmeister && readlink -f "$(command -v werkmeister)"
npm prefix -g
claude plugin list
ls ~/.werkmeister/config.yaml
```

- Node.js must meet `engines.node` in the root `package.json`. Git and Docker with Compose v2 are needed too. Help them install what is missing.
- `npm prefix -g` must be a folder the person can write to. If it needs root (`/usr`), offer `npm config set prefix ~/.npm-global` and adding `~/.npm-global/bin` to PATH. Don't run npm with sudo.
- If workspaces are running (`werkmeister workspace list`), say that this swaps the CLI under them, and ask before going on.
- If `~/.werkmeister/config.yaml` exists, the machine is already set up. Copy it, `~/.werkmeister/env.sh` and `~/.claude/settings.json` to a backup folder. Never move or delete `~/.werkmeister`.

## 3. Get pnpm and build

`pnpm` has to be on PATH. `corepack pnpm` alone isn't enough: turbo looks for a `pnpm` binary and stops with "Unable to find package manager binary".

```bash
corepack enable pnpm
```

If that fails with `EACCES`, Node.js is installed system-wide. Put the shim in the npm folder instead:

```bash
corepack enable --install-directory "$(npm prefix -g)/bin" pnpm
```

Then build every package. The first build takes a minute or more.

```bash
pnpm install --frozen-lockfile && pnpm run build
```

## 4. Link the CLI and the plugin

```bash
WERKMEISTER_REPO="$PWD" bash plugins/werkmeister/skills/install-check/check.sh --fix
```

This replaces an npm install of the CLI with a link to `apps/cli`, and adds `plugins/werkmeister` to `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json`. It exits 1 because it found drift to fix. An `env.sh` line that still says `DRIFT` is expected until step 6. An `ERROR` line isn't: fix it before going on.

`WERKMEISTER_REPO` matters on a machine that had the npm install: without it, the script looks for the repo next to the npm package.

## 5. Remove the marketplace plugin

Only if step 2 listed `werkmeister@werkmeister`. An installed copy overrides the one in this checkout.

```bash
claude plugin uninstall werkmeister@werkmeister
```

`claude plugin list` should now show `werkmeister@inline` with a path in this checkout.

## 6. Point the machine config at this checkout

**New machine** (no `~/.werkmeister/config.yaml`): the person runs the wizard in their own terminal. It waits for typed answers and may ask for a sudo password.

```bash
werkmeister machine setup
```

**Already set up:** keep the answers they gave before, and move only the paths and the daemon.

```bash
werkmeister machine config --write
werkmeister daemon install
werkmeister registry sync
werkmeister infra connect
```

Have the person run `daemon install` in a normal terminal. It saves the PATH it was started with into the service, and a Claude Code session adds temporary folders to that PATH. `infra connect` restarts the dashboard on this build.

## 7. Install the VS Code extension

Skip this if the person doesn't use VS Code.

```bash
pnpm --filter werkmeister-vscode install:local
```

It needs the `code` command. For a remote machine (Remote - SSH, WSL), run it in VS Code's own terminal, so that `code` installs the extension on that machine.

## 8. Check it

```bash
bash plugins/werkmeister/skills/install-check/check.sh
werkmeister --version
werkmeister daemon status
code --list-extensions --show-versions | grep werkmeister
```

`check.sh` must end with `RESULT clean`. Report each line that isn't `OK`, with its output. Don't call the install done while one is left.

Then tell the person to:

- restart Claude Code, so that it loads the plugin from this checkout
- reload the VS Code window
- open a new shell
- not run `npm i -g werkmeister` or `npx werkmeister machine setup` on this machine: either one replaces the link

To update later, run `check.sh --pull` with no feature workspace mid-run. It also reinstalls a stale VS Code extension, or prints the command to run in VS Code's own terminal.
