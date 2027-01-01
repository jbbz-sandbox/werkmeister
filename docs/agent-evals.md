# Agent evals

Find out whether a change helps agents or hurts them. `werkmeister eval run` gives a real Claude Code agent a fixed set of small tickets and scores each run. `werkmeister eval compare` prints what changed between two runs.

Use it before you change a standard, a stage contract, the default model or the context strategy for everyone.

## Run a suite

A run spends money, so `--cap-usd` is required. Log in first: export `CLAUDE_CODE_OAUTH_TOKEN`, which `claude setup-token` makes. On macOS the Keychain item `claude-code-oauth-token` works too, and a run needs the `timeout` command from GNU coreutils (`brew install coreutils`).

```sh
werkmeister eval run standard --cap-usd 12 --out before.json
# make your change, then:
werkmeister eval run standard --cap-usd 12 --out after.json
werkmeister eval compare before.json after.json
```

Change one thing between the two runs. `compare` lists the settings that differ and warns when there are none or several.

The same ticket can go differently twice. Add `--repeats 3` before you trust a small difference. `compare` then shows averages, and passes as `2/3`. A `-` means that a run has no figure, such as the cost of one that timed out.

Every option is in the [CLI reference](cli-reference.md).

## The standard suite

| Task | Work | What it asks for |
|---|---|---|
| `bugfix-stock-retry` | bug fix | stop a stock lookup from retrying forever while its service is down |
| `feature-login-lockout` | feature | lock a user out after five failed logins, and log each failure |
| `refactor-order-totals` | refactor | move repeated order arithmetic into one place |

Each task starts in a new temporary workspace with its own HOME. The agent gets the ticket and the same stage contracts a real workspace gets. It never sees the hidden tests.

## Replay merged tickets

The `replay` suite gives the agent real tickets that already merged, each started from the commit before its fix.

```sh
werkmeister eval run replay --cap-usd 8
```

| Task | Work | What it asks for |
|---|---|---|
| `sw-1722-migrate-config-secret` | bug fix | stop `machine migrate` from printing a line of a broken config file, which can hold a secret |
| `sw-1753-repeated-usage` | bug fix | count the tokens of a Claude response once, not once for each transcript line |

It needs network access and `pnpm`: each task fetches its commit from GitHub, then installs and builds it. A task that can't be fetched, installed or built ends as `harness-error` before the agent starts, and spends nothing. The start code is installed once more for the scoring, in a clean copy. If that fails, for example because the network is down, the task ends as `harness-error` with its money spent and no score.

A replay is scored like any other task. Its hidden tests are the real fix's own. An agent whose code doesn't build fails all of them.

### How the answer is kept out

- Only the commit before the fix is fetched. Its files go into a new repo as one commit, so the agent's copy has no history and no git remote on GitHub. The repo's `.claude/` and `.werkmeister/services.yaml` are left out: the workspace has its own.
- The ticket's text is the one it had when work on it began. Comments, links to GitHub and mentions of the pull request that fixed it are left out. A suite is refused when a replay's text links to GitHub or names a pull request in a usual form, such as `PR #12`. The check can miss other forms, so read the text too.
- Every eval session runs without Claude Code's web tools, `WebFetch` and `WebSearch`.

Some ways stay open:

- The installed werkmeister is newer than the fix, so its code holds the fix, and its suites hold the hidden tests. The agent runs as your user and could read them.
- A model may have been trained on the fix. Nothing here can tell.

### Add a ticket

Pick one whose fix is a single commit in a repo that anyone can fetch. Make a folder in `packages/werkmeister-eval/suites/replay/` with no `repo/`, and a `task.yaml` like this one:

```yaml
title: "machine migrate: a pre-rename config.yaml that doesn't parse can print the bad line, secret included"
work_type: bugfix
ticket: |
  …
replay:
  issue: SW-1722
  frozen_at: 2026-12-31T04:11:39Z
  repo: https://github.com/jbbz-sandbox/werkmeister.git
  commit: e2b5244e5dfbb9b246ca5002cdc40a7d11df2189
  install: [pnpm, install, --frozen-lockfile, --filter, werkmeister-core...]
  build: [pnpm, --filter, werkmeister-core, run, build]
  test: "pnpm --filter werkmeister-core run build && cd packages/werkmeister-core && node --test 'test/migrate*.test.mjs'"
hidden_tests: [hidden/packages/werkmeister-core/test/migrate-config-secret.test.mjs]
hidden_test_count: 2
must_change: [packages/werkmeister-core/src/migrate.ts]
must_not_change: [package.json, pnpm-lock.yaml]
standards: []
```

1. Set `commit` to the full SHA of the commit before the fix.
2. Set `frozen_at` to the time the ticket moved to In Progress, or to the fix's author date if it never did. In the ticket's history in Jira, undo each later edit to the title and description. Leave the comments out, and cut links to GitHub and mentions of the fix's pull request. `issue` is for people: the agent is never given it.
3. `install` and `build` are commands as lists, run with no shell. They may only make files that the repo's `.gitignore` names, and may not change a tracked file: otherwise the task ends as `harness-error` before the agent starts. `test` is a shell command, which the gate runs in the agent's workspace. Keep it well under 4 minutes, the gate's limit there.
4. Copy the fix's own test files into `hidden/`, at the paths they have in the repo. Check that they fail on the start code and pass on the fix, in under a minute, and that they don't fail another correct fix over its wording.

## What each score means

The results file is JSON, with one entry per task. It is saved after every task, so a stopped run keeps what it has.

**`status`** says how the run ended.

| Status | Meaning |
|---|---|
| `finished` | the agent ended by itself |
| `timed-out` | stopped at `--timeout-min` |
| `over-budget` | stopped at `--task-usd` |
| `agent-error` | Claude Code failed, for example on a refused login or an outage; `error` says why |
| `harness-error` | the harness failed, or the machine was too busy to trust the final gate, so the entry may lack scores. `gate.json` in the task's folder shows the failed rows |
| `not-run` | the cap or an interruption came first |

The last three say nothing about your change, so `compare` leaves those runs out and says how many there were. `eval run` then exits 3.

**`success`** says whether the ticket was done. `passed` is true when all the hidden tests pass, every file the ticket needs was changed, and no file it must leave alone was.

**`run`** says how the work went.

| Field | Meaning |
|---|---|
| `gate` | each row of `werkmeister pr gate`, run by the harness at the end. `null` when the agent wrote no PR file; failed with no rows when the gate can't read the one it wrote |
| `tables` | whether the acceptance, exercise and review tables were all PASS |
| `agentGates` | the agent's own gate runs, and how many failed. A full one always fails on the `approved` row, which only a person can clear; `pr gate --tests` has no such row |
| `prFile` | the PR file's status as the agent left it |
| `denies` | refused tool calls: by permission rules, by a hook, and by the standards gate. The last is how standards are delivered, so `compare` leaves it out |
| `stops` | how often the agent asked a person, and whether it ended early with no PR file |
| `sessions`, `toolCalls`, `wallMs` | the sessions used, calls per tool, and time in milliseconds. The time includes any the agent spent waiting, such as on a wake-up it set itself |
| `tokens`, `subagentTokens`, `costUsd` | tokens of the agent and of its subagents, and Claude Code's own cost figure. The cost is `null` when a session was stopped or crashed, and the cap is then charged all that the task had left |

**`standards`** says whether the code followed the standard the task touches: `applied`, `violated` or undecided. It never changes `success`, and `compare` prints it in its own table. It is `null` on a machine with no standards tree, and `error` says so. The file also records a hash of the standards' files, so `compare` shows an edit you haven't committed. It can't do that for uncommitted changes to werkmeister: commit those before you compare two builds.

**`context`** says how full the context window got: the peak, the first turn, compactions, the size at the first code edit and at each stage's end.

To check a score by hand, open the folder named like the results file, without `.json`. It holds the transcripts, the diff, the hidden tests' output and the stage files.

## Compare context strategies or sessions

```sh
werkmeister eval run standard --cap-usd 12 --out icm.json
werkmeister eval run standard --cap-usd 12 --context-strategy jit --out jit.json
werkmeister eval compare icm.json jit.json
```

With ICM, `--new-session-at 3` starts a new session at stage 3 and hands over only the files. Compare it with a run in one session to see what a fresh context is worth.

## Limits

- Only Claude Code is supported.
- The agent is not isolated from your machine. `gh` and `docker` are stand-ins, and `werkmeister` commands that reach outside the workspace are switched off. A command that names a real path can still reach it.
- Claude Code checks its budget between turns, so a task can end slightly above `--task-usd`.
- The `standard` suite's tasks are small and made up. They show whether the workflow holds up, and say little about large changes.
- Nothing deletes old results in `~/.werkmeister/evals`. They hold full transcripts.
- What the agent leaves running is ended with its session, except a process that started a session of its own.
- A run that is killed outright leaves a `werkmeister-eval-` folder in the system's temp folder.
