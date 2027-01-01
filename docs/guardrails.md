# Guardrails

What stops an agent in a workspace from doing X? Nine things do. This page says, for each, what it blocks, when it applies, which harnesses enforce it, where it leaks and how to get past it legitimately. The detail stays in the feature docs it links to.

**None of them is a security boundary.** They steer an agent that is trying to follow the rules. Most are prefix or pattern matches, and each hook fails open: if it errors, the action goes through. Do not rely on one to contain an agent you do not trust.

| Guardrail | Stops | Claude Code | Codex | OpenCode | MCP |
|---|---|---|---|---|---|
| [Autonomous rules](#autonomous-allow-and-deny-rules) | risky commands in an `autonomous` run | yes | yes | deny list only | no hooks |
| [PR guard](#pr-guard) | opening a PR around `werkmeister pr open` | yes | yes | yes | no hooks |
| [Shell edit guard](#shell-edit-guard) | shell edits of code, and restores over uncommitted changes | yes | yes | yes | no hooks |
| [Docker socket guard](#docker-socket-guard) | a `docker run` that hands a new container the Docker socket | yes | yes | yes | no hooks |
| [Standards gate](#standards-gate) | the first edit before standards are loaded | yes | yes | yes | no hooks |
| [Queued-session deny](#queued-session-deny) | container and CPU commands while queued or paused | yes | yes | yes | no hooks |
| [Scheduler budget](#scheduler-budget-and-admission) | starting a feature that does not fit the machine | yes | yes | yes | yes |
| [Home read guard](#home-read-guard) | reading the person's own `~/.werkmeister` | yes | yes | yes | no hooks |
| [Stop guard](#stop-guard) | ending a turn with an unasked `status: proposed` item | yes | no | no | no |

The Codex column follows [Harnesses](harnesses.md), which says Codex gets the same hooks; it has not been run against each guardrail here. A generic MCP harness (`harness: mcp`) has no hooks, so no guardrail that is a hook runs there.

## Autonomous allow and deny rules

- **Blocks / lets through.** Blocks, in `permissions.deny`, the commands an unattended run must never run. They are git options that run code or reach outside the repo (`-c`, `config`, `--exec-path`, `--output`, `--no-index`), `node` and `python3`, and the CLI's destructive and shared-infrastructure verbs. So are `docker stop`/`rm`/`system prune` and friends, global `npm`/`pnpm` installs and `publish`, and `gh pr merge`. It also blocks edits to `.env*`, `workspace.yml`, the permissions record and `.git`, and the werkmeister MCP tools that start, stop or remove things. Lets through, in `permissions.allow`, what a run needs to reach `werkmeister pr open`, scoped to its own feature: git, read-only `gh`, its own containers, local build and test.
- **When it applies.** `autonomous: true`, in both the JIT and ICM strategies. An interactive workspace gets only the denies its git rules need (`git *--output*`, `git *--no-index*`, `git *--pathspec-fr*`); they also refuse a git command that only mentions one of those options, such as in a commit message.
- **Harnesses.** Claude Code writes both lists into `.claude/settings.json`. OpenCode translates the deny list's shell rules into its plugin. On Codex the same writer targets `.codex/hooks.json`.
- **Known gaps.** The rules are prefix matches. `npm install foo -g` (flag last), a test script an agent edited, and a repo's own git hook still run. A bare `claude` from the agent's own shell is not denied.
- **Get past it.** Set `autonomous` to `false` and rerun `werkmeister workspace init` (or `werkmeister feature up`): both lists are removed from `.claude/settings.json`. A person's broader allow rule does not beat a deny; run the command yourself.

Detail: [Context strategies](context-strategies.md), [Docs sync](docs-sync.md) (the lists are generated into the first from `hooks_gen.ts`).

## PR guard

- **Blocks / lets through.** Denies `gh pr create` in Bash and the GitHub MCP's `create_pull_request`, and points at `werkmeister pr open`, which runs the gate and records the URL. The phrase inside a quoted string, a heredoc body or a grep pattern is allowed.
- **When it applies.** Every workspace, both strategies, interactive or autonomous.
- **Harnesses.** Claude Code, Codex and OpenCode. Not MCP.
- **Known gaps.** `bash -c "gh pr create"` and `eval "…"` are quoted strings, so they pass. The hook fails open.
- **Get past it.** Write the PR file, have the person set `status: approved`, run `werkmeister pr open`. It runs `gh` itself, outside the Bash tool, so the guard never sees it.

Detail: [Workspace lifecycle, The PR guard](workspace-lifecycle.md#the-pr-guard).

## Shell edit guard

- **Blocks / lets through.** Denies `sed -i`, `perl -pi`, `cp`, `mv` and `>`/`>>` redirects (heredocs included) into a file in a code worktree, and points at the Edit and Write tools. Also denies `git checkout [<ref>] -- <path>` and `git restore <path>` when the path has unstaged changes, and suggests a WIP commit. Lets through `sed -n`, writes outside the code worktrees (the scratchpad, `/tmp`, `stages/*/output/`, `.werkmeister/logs/`), `git restore --staged`, and restoring a deleted or a conflicted file. A path that starts with a variable is resolved when the same command set it once, to one plain path (`C=<path>; cat > $C/x`). Any other `git` path or `sed -i` file the shell fills in (`"$f"`, `$(…)`, `xargs`) counts as any file in the current folder. So does a `cp` or `mv` destination that `xargs` fills in. The `sed -i`, `cp` and `mv` messages then say that the path can't be resolved.
- **When it applies.** Every workspace, both strategies, interactive or autonomous. It is part of the PR guard's hook (`werkmeister internal pr-guard`), so an existing workspace gets it with the CLI upgrade.
- **Harnesses.** Claude Code, Codex and OpenCode. Not MCP.
- **Known gaps.** `tee`, a script, a `node` heredoc or `node -e` (its path is built inside JavaScript), or a command inside `docker exec` still write. So do a redirect, `cp` or `mv` to a variable the command didn't set, or set from another (`F=src/$n.ts; cp x $F`), a relative path after `cd` to one, `git reset --hard`, `git clean`, and `git checkout HEAD -- <path>` over a change that is staged only. A `cd` or `pushd` out of the worktree counts even when it fails or never runs, and `pushd +1` is not followed. A `pushd` to a folder it can't work out counts as staying, so a `cp` there is refused: use `cd` or a full path. A temp folder is known only in `pushd "$(mktemp -d)"` followed by one `cp` and nothing else, and in a command that starts with `mktemp -d | xargs -I{} cp …`. There the `cp` may have plain paths and only the options `-a`, `-p`, `-r`, `-R` and `-f`, and the command may not name `TMPDIR`. A variable changed later in a function keeps its first value. One changed later in a loop or through `eval` counts as unknown, so `sed -i` on it is refused, but a redirect, `cp` or `mv` to it passes. In a worktree, `xargs -I{} mv {} {}.old`, `xargs cp` with both paths piped in, and a `cp` to a hand-written `"$@"` are refused for outside files too. It reads the state before the whole command runs, so a WIP commit goes in its own call. The hook fails open.
- **Get past it.** Edit the file with Edit or Write. Rename a tracked file with `git mv`. A binary file, which neither tool can write, is yours to copy in from your own terminal. To drop a change on purpose, commit it first, then restore.

Source: `packages/werkmeister-core/src/edit_guard.ts` and its tests (`edit-guard.test.mjs`).

## Docker socket guard

- **Blocks / lets through.** Denies a `docker run` or `docker create` that gives the new container the Docker socket, which controls every container and the host. That is `-v` or `--mount` of the socket, `--use-api-socket`, and `--volumes-from` a container that mounts it. Read-only (`:ro`) changes nothing. A path counts as the socket when its name is `docker.sock`, or when it is, or is a folder that holds, `/var/run/docker.sock` with links followed, so `-v /:/host` is denied too. For `--volumes-from` the guard asks Docker for that container's mounts. It also denies when it can't read them: an unknown name, a word that is no container name, or no answer within 3 seconds. The same goes for a name in a variable the command didn't set, and for a `docker` option before `run`, such as `--context`. Lets through a run that mounts only other folders, such as the worktree, and every other `docker` command. What follows the image is the container's own command and is not read. A `-v` or `--mount` path that starts with an unknown variable passes unless it ends in `docker.sock`; `${NAME:-path}` counts as the value the command set, or else as `path`.
- **When it applies.** Every workspace, both strategies, interactive or autonomous. It is part of the PR guard's hook (`werkmeister internal pr-guard`), so an existing workspace gets it with the CLI upgrade. The containers werkmeister starts itself, such as with `werkmeister feature up`, are not affected: the hook sees only commands the agent types.
- **Harnesses.** Claude Code, Codex and OpenCode. Not MCP.
- **Known gaps.** `docker compose run -v`, a `docker run` in a script or inside `docker exec`, and a mount hidden in a variable (`docker run $OPTS`) pass. So does a socket path the shell completes in any other way. Examples are a variable in its middle (`/var/run/$F`), one the command sets twice or in a `for`, a default inside a default, and `${NAME:=path}`. Others are `$PWD` or `$(pwd)` in the socket's folder, a glob and braces. So do `docker $FLAGS run`, other programs such as `docker-compose` and `podman`, rootless Docker's folder, and a `docker run` behind a wrapper the scanner doesn't know (`setsid`, `stdbuf`, `ionice`, `doas`, `sg`, or `sudo` and `timeout` with some options). So do a named volume whose driver options point at the socket, and a remote engine reached over TCP. `DOCKER_HOST=…` or `DOCKER_CONTEXT=…` before `docker run --volumes-from` is ignored: the lookup uses the hook's own engine. A value counts as set even when it never takes effect: in a branch that doesn't run, before an `unset`, or not exported to an inner `sh -c`. The guard reads the state before the whole command runs, so a link, a `docker rename` or a `docker context use` earlier on the same line isn't seen. A path that `xargs` or `find -exec` fills in, a relative path after a `cd` to an unknown folder, and a link the guard may not read (`/proc/1/root`) pass too. Mounts of `~/.werkmeister` and `~/.kube` are not checked. Any other error lets the command through.
- **Get past it.** Mount only the folders the command needs, or run the command in your own terminal.

Source: `packages/werkmeister-core/src/docker_guard.ts` and its tests (`docker-guard.test.mjs`).

## Standards gate

- **Blocks / lets through.** Denies the first `Edit` or `Write` per session and domain once; the retry goes through. Compact and clear reset it. On JIT the deny says which skill to load. When JIT's manifest carries a `phase_gate`, source edits are denied until a matching note exists in `.werkmeister/notes/`; that deny repeats, records no state and never covers edits under `.werkmeister/`.
- **On ICM.** The deny carries the full text of every standard that governs the file, read from its `STANDARD.md` at that moment. The first one also carries the universal standards (such as `comments`), which never cause a deny themselves. A standard a repo opted out of is skipped for that repo's files. Each subagent is denied once per standard too, apart from the main session. So a build stage's contract reads only the standards for any code edit up front; on a harness with no hooks it reads every row.
- **When it applies.** Where `.werkmeister/standards.json` exists. JIT writes it whenever the standards tree has a module. ICM writes it at `workspace init`, `feature up` and `skills sync`, when an active standard is not universal. Without the file the gate lets everything through.
- **Harnesses.** Claude Code (`Edit|Write`), Codex (`apply_patch`) and OpenCode. Not MCP. ICM's gate on Codex is covered by tests, not by a run in Codex itself.
- **Known gaps.** OpenCode does not tell the gate about a compaction, so a delivered standard is not sent again there. On ICM a file only universal standards govern, such as a stylesheet, is never denied. The gate reads the path of an edit tool call, not a shell command (the [shell edit guard](#shell-edit-guard) refuses the common ones). It is deny-once, so after the first retry it steers nothing. Any error lets the edit through.
- **Get past it.** Apply what the deny says, then retry the edit. For a `phase_gate`, write the note it names (`NNN-<note>-<slug>.md` with the status it asks for).

Detail: [JIT context system](jit-context-system.md), sections 2, 5.6 and 6.

## Queued-session deny

- **Blocks / lets through.** While the workspace waits for capacity (`.werkmeister/waiting.json`), denies commands that need its containers or the CPUs: `docker` (not `docker ps`), `pnpm`, `npm`, `npx`, `node`, `turbo`, `vitest`, `with-temp-home`, `werkmeister feature restart` and `pr gate`/`pr open`, and the matching MCP tools. It looks inside `sh -c`, `eval`, `find -exec` and `git -x`. Edits, git, the record, `werkmeister feature stop` and prompts go on. While the workspace is paused (`paused.json`), it blocks every tool call and prompt instead.
- **When it applies.** Queued: only when the whole feature waits, not for a single service start. Paused: until Resume. Both strategies.
- **Harnesses.** Claude Code, Codex and OpenCode run it through the agent-state hook. Codex gets the deny without the turn-ending `continue: false`. Not MCP.
- **Known gaps.** A program not on the held list passes, and so does a script that starts one. A stale queue entry whose containers already run is cleared instead of holding anything.
- **Get past it.** Wait for the grant (`werkmeister budget status` shows the queue), end the turn (a notice resumes the session), or run `werkmeister feature stop`. For a pause, press Resume.

Detail: [CLI reference, werkmeister feature up](cli-reference.md): "What a queued session can do".

## Scheduler budget and admission

- **Blocks / lets through.** Not a hook on a tool call. It decides whether `werkmeister feature up` starts now or waits (exit 75). A feature that does not fit the memory and CPU budget queues. A start may stop idle or human-check features to make room, never a working one unless a person started it. A feature that has waited past five minutes stops being passed by later arrivals. A Mac load over its limit holds every start.
- **When it applies.** Every start with local services, regardless of harness or strategy. `with-temp-home` also waits on the Docker VM's load.
- **Harnesses.** All of them, MCP included: it lives in the CLI and the daemon.
- **Known gaps.** It does not limit what a running agent does, only whether its containers start.
- **Get past it.** Wait, free a slot with `werkmeister feature down` on another feature, or raise the `budget` keys in the machine config.

Detail: [CLI reference, werkmeister budget status](cli-reference.md), [Docker resource optimization](docker-resource-optimization.md).

## Home read guard

- **Blocks / lets through.** Denies a direct read of the person's `~/.werkmeister` (`config.yaml`, `services.yaml`, `secrets.env` and the rest): the Read, Grep, Glob and LS tools, a `<` redirect, and shell readers such as `cat`, `grep`, `sed`, `jq`, `ls` and `find`. It looks inside `sh -c` and `eval` too. The message names what to use instead: the repo's own `.werkmeister/services.yaml`, `werkmeister project list`, `werkmeister machine config`, or asking the person. Lets through every `werkmeister` command. That includes `werkmeister machine config --show`, which masks secrets and so is not such a read. Also lets through the standards folder (`~/.werkmeister/standards/` unless `overrides.standards_dir` moves it), which the stage contracts send a run to. The same goes for the generated files under `~/.werkmeister/infra/`, anything run through `with-temp-home`, and a command that only mentions the path, such as a grep pattern or a commit message. After `export HOME=…`, and inside `HOME=… sh -c '…'`, `~` is no longer the person's folder and passes; the absolute path is still refused.
- **When it applies.** Every workspace, both strategies, interactive or autonomous. It is part of the agent-state hook, so an existing workspace gets it with the CLI upgrade.
- **Harnesses.** Claude Code, Codex and OpenCode. Not MCP.
- **Known gaps.** A script, `python3` or `node`, a command inside `docker exec`, a path held in a variable, and a program not on its list still read. So does a `find`, `cp -r`, `rsync`, `tree -a`, `diff -r` or `grep -d recurse` that starts in a folder above it, such as the home folder; a Grep, `grep -r` or `rg --hidden` there is refused. An `rg` there whose `-g` or `--glob` matches the hidden folder still enters it (`rg -g '*'`). The text of a here-string passes only for `cat`, `grep` (also `egrep` and `fgrep`), `rg` or `jq` alone on the line. A heredoc fed to `HOME=/tmp/x bash` (or `sh` or `dash`, with a HOME under `/tmp`) passes only when it is the whole command and its body runs nothing but simple commands such as `cat`, `grep`, `ls`, `cd` and `werkmeister`. A backslash in the body, or a `${…}` other than `${NAME}`, gets it refused too. Any other heredoc fed to `HOME=… bash` is judged with both that HOME and the person's own, and refused if either reaches the folder. Symlinks are not followed: with `/tmp/link` pointing at the home folder, `cat /tmp/link/.werkmeister/…` still reads, and so does a heredoc fed to `HOME=/tmp/link bash`. The guard follows `HOME=…` in the order written, so an assignment the shell never keeps (`export HOME=/tmp/x | true`) still excuses `~`. The other way round, `HOME=/tmp/x sh -c "cat \$HOME/.werkmeister/…"` is refused although it reads the temp folder; single quotes pass. A relocated config guards the whole folder it lies in, so keep it in a folder of its own. The hook fails open.
- **Get past it.** Use the named command, or read the file in your own terminal.

Source: `packages/werkmeister-core/src/home_guard.ts` and its tests (`home-guard.test.mjs`).

## Stop guard

- **Blocks / lets through.** Blocks ending a turn while any `stages/*/output/*.md` holds a line that starts `status: proposed`, so a human check cannot go unasked because a question call was interrupted as the session ended. It also blocks while a `stages/*/output/pr-*.md` reads `status: draft` (the PR file's approval is the person's, so even an `autonomous` workspace is told to ask it with `AskUserQuestion`); the block names the file. For proposed items it names the count and the files. In an interactive workspace it says to walk each item with `AskUserQuestion` (batches of 4, recommended option first) and flip it to `decided` with the approved-in-chat note. In an `autonomous` workspace (`autonomous: true` in `workspace.yml`) it says to flip the items its self-check settles and ask only what a person must answer. Both messages add when to leave an item `proposed` and stop again: the person parked it or left the review for later, or still has to run a `!` command whose result the agent needs. The draft PR file's message has that last exception too. It lets the stop through when no item is proposed or when the session is not in a workspace.
- **When it applies.** Every workspace with `stages/`, both strategies, interactive or autonomous. It waits while a PR gate runs: no block while `.werkmeister/gate-running` is under three minutes old, because a proposed `review.md` is waiting on that gate. It also waits while Claude Code reports background work in the session (a shell command, a subagent, a monitor). Each task holds the block back for an hour at most, from the first stop that saw it, so a dev server left running cannot hide an item for good. A draft PR file waits on neither, so it still blocks.
- **The re-block rule.** It blocks while any item is left, not until one question is answered: a batch of 4 answered no longer lets the other 3 through. When Claude Code reports `stop_hook_active` (the agent was already told once), it blocks again only while the count keeps falling below the count at the last block. The count includes items that wait on a gate or background work, so one that is freed after a draft PR file was approved is still asked. A stop with as many items left as before is a gate the person deferred, so it goes through, and the next block starts over from there. Example from the tests: 7 proposed, block; 3 left after a batch, block; 3 still left on the next stop, allowed.
- **Harnesses.** Claude Code only: it is the werkmeister plugin's `Stop` handler. Codex, OpenCode and MCP have no equivalent.
- **Known gaps.** An agent can edit the `status:` line itself. Only `.md` files directly in `stages/*/output/` and only a line starting `status: proposed`, or `status: draft` in a `pr-*.md` with a `repo:`, `branch:` or `adopted:` line, count; a draft counts as one item in the re-block rule. Esc on a question is not covered: Claude Code does not run `Stop` on a user interrupt, so the stage contracts also say to ask again. Background work that ends just before the stop is no longer reported, so the guard can still ask before the agent has read its result. An item that waited is asked only at the next turn's stop when the person defers a draft PR file and the work ends in that same turn. Any error reading the record lets the stop through.
- **Get past it.** Answer each question and flip its item to `decided` or `approved`. To defer, stop again without changing anything.

Source: `plugins/werkmeister/hooks/stop-guard.ts` and its tests (`stop-guard.test.ts`, `gate-running.test.ts`). Nothing else documents it.
