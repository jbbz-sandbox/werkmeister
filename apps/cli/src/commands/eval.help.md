## Description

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

## Examples

```sh
werkmeister eval run standard --cap-usd 12
werkmeister eval run standard --cap-usd 12 --context-strategy jit --out jit.json
werkmeister eval run standard --cap-usd 3 --task-usd 1 --model claude-haiku-5-5
werkmeister eval run standard --cap-usd 12 --new-session-at 3
werkmeister eval run replay --cap-usd 8
werkmeister eval compare icm.json jit.json
```
