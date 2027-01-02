# Adding a harness

A harness is the agent CLI a workspace runs under: Claude Code, Codex, OpenCode, Cursor / Grok
Build, or a generic MCP client. This page is the contract each one meets, and the steps to add another (Gemini CLI, Aider,
an in-house runner) as one new module. To set up a workspace for an existing harness, see
[Harnesses](../harnesses.md).

## How werkmeister picks a harness

The ids are a closed list, `HARNESS_IDS` in `packages/werkmeister-core/src/harness/types.ts`:
`claude` (the default), `mcp`, `codex`, `opencode` and `cursor`. A workspace names its harness with
`harness:` in `.werkmeister/workspace.yml`; a missing or blank field means `claude`, and any other
value fails with `UNKNOWN_HARNESS`.

Each harness has two halves:

- a **layout** (`HarnessLayout`): which files werkmeister writes for it, and where.
- an **adapter** (`HarnessAdapter`): how werkmeister drives and reads its sessions.

Callers never name a harness. They ask `harnessLayoutFor(workspace)` for the layout and
`harnessFor(workspace)` for the adapter, both in `harness/layout.ts`. Code with no workspace (refine,
the issue form, `detect --assist`, PR reconcile) uses `harness()`, also there: the adapter that
`harness:` in `~/.werkmeister/config.yaml` names, or Claude Code
([the machine's default harness](../harnesses.md#the-machines-default-harness)). The generic `mcp` harness has no session store werkmeister reads, so it uses Claude's adapter.

## The layout contract

| Field | Claude Code | Codex | OpenCode | Cursor | Generic MCP |
|---|---|---|---|---|---|
| `instructionsFile` | `AGENTS.md` | `AGENTS.md` | `AGENTS.md` | `AGENTS.md` | `AGENTS.md` |
| `importStub` | `CLAUDE.md` | none | none | none | none |
| `skillsDir` | `.claude/skills` | `.agents/skills` | `.agents/skills` | `.agents/skills` | `.agents/skills` |
| `settingsFile` | `.claude/settings.json` | none | none | none | none |
| MCP server registered in | `.mcp.json` | `.codex/config.toml` | `opencode.json` | `.cursor/mcp.json` | the daemon URL, by hand |
| `hooks` | `true` | `true` | `"own"` | `true` | `false` |
| `agents` | yes | no | no | no | no |
| `questionTool` | `AskUserQuestion` | none | `question` | none | none |
| `permissionProbe` | yes | no | no | no | no |
| `devcontainer` | yes | no | no | no | no |

- `importStub` is a file holding only `@AGENTS.md`, for a harness that reads its own name first.
- `settingsFile` is the Claude-shaped settings file that takes `model`; `werkmeister machine migrate`
  writes the model there.
- With no `questionTool`, a human check asks its questions as a plain-text block.
- With no `permissionProbe`, init and `werkmeister machine migrate` remove `.werkmeister/bin/claude-probe`,
  which reads only Claude Code's permission denials, and the generated rules say no probe exists.
- `devcontainer: false` means init removes a generated `.devcontainer/devcontainer.json`: the
  generated one installs Claude Code only.
- `notice()` returns text appended to the instructions file, or `""`.

## Hooks support

`hooks` is a `HooksSupport`, one of three cases:

- `available: true`: the harness reads Claude-shaped hook files (`.claude/settings.json`, or
  `.codex/hooks.json` for Codex, `.cursor/hooks.json` for Cursor), and `harness/claude/hooks_gen.ts`
  writes them.
- `available: false` with a `reason`: it runs no hooks. Init prints the reason.
- `available: "own"` with `write(workspaceRoot)` and `missing`: the harness has its own hook files.
  `write` writes them and returns the main one's path (OpenCode:
  `.opencode/plugins/werkmeister.js`). `missing` names the werkmeister hooks that don't run there
  (OpenCode: `session-start context, auto-stop`), and init prints it.

How a harness reads a hook's output goes in `harness/hook_output.ts`, which imports nothing. Codex,
for example, fails a PreToolUse hook whose output also ends the turn, so its denies don't.

## Turns

- `sendTurn(key, cwd, body, sessionId, model, opts)` starts one headless turn in `cwd`, continuing
  `sessionId` or starting a new session when it is null. `key` names the turn for `turnStatus`.
  `opts.unattended` runs it under the workspace's autonomous-mode rules; `opts.wait` waits for it to
  end and returns a `TurnResult` whose `denied` lists the tool calls refused for lack of approval.
  Without `wait` it returns null once the turn starts.
- `turnStatus(key)` is `idle`, `running`, `done` or `failed`. `idle` means this process started no
  turn under that key, which is also the case after a restart.
- `ask`, `askJson` and `askOrThrow` run one headless question with no session.
- `askRepo(repoRoot, prompt, schema)` runs one read-only question about a repo and returns JSON that
  matches `schema`, or throws a `WorkspaceError` that says why there is none. The repo may be
  untrusted: load none of its config, plugins or MCP servers, and allow no writes. A harness that
  can't enforce a schema uses `schemaPrompt` and `checkedAnswer` from `harness/answer.ts`.
- `harness/turn.ts` is the shared runner: detaching, the start grace period and the turn registry.

## Using a harness's SDK

Prefer the harness's own CLI: the person already has it, with their login. If you need an SDK, nobody
on another harness should have to install it:

- Import it only under `harness/<id>/`. The conformance suite fails on an import anywhere else; add
  the package to its `SDKS` map.
- Load it on first use with `await import(…)`, never at the top of a file. `import type` is fine.
- In `packages/werkmeister-core/package.json`, make it an optional peer (`peerDependencies` plus
  `peerDependenciesMeta`). In `apps/cli/package.json`, put it in `optionalDependencies`, and add it to
  `external` in `apps/cli/esbuild.mjs`.
- Turn "not installed" into a `WorkspaceError` that names the install command, as `sdkLoadError` in
  `harness/claude/cli.ts` does.
- Add its row to [Third-party software](../third-party.md), with its licence.

## Opening and resuming sessions

- `resumeCommand(sessionId, model, prompt?, opts?)` returns the shell command that opens a session
  in a terminal: that session, the newest one with `opts.last`, or a new one. `prompt` becomes its
  first message as one single-quoted argument. `opts.remoteControl` names a Remote Control session
  and is ignored by a harness without Remote Control.
- `openIn(ws)` is true when an interactive (not headless) process of the harness has its cwd in
  `ws`. Resume asks it before sending a headless turn, which would fork an open session.
- `permissionMode(sessionFile)`, optional, returns the permission mode the session last recorded.
  Resume sends "continue" headless only when it reads `auto`; a harness without it skips the check.
- `reconcileCommand(dir, ctxFile, prompt)` starts a tools-off PR-reconcile session.

The flags each adapter uses, checked against the installed binaries:

| | Claude Code 2.1.353 | Codex 0.166.0 | OpenCode 2.2.5 | Grok 1.0.116 |
|---|---|---|---|---|
| new session | `claude` | `codex` | `opencode` | `grok` |
| newest session | `--continue` | `resume --last` | `--continue` | `--continue` |
| one session | `--resume <id>` | `resume <id>` | `--session <id>` | `--resume <id>` |
| first message | positional | positional | `--prompt` | positional |
| Remote Control | `--remote-control <name>` | none | none | none |
| headless form | `-p` / `--print` | `exec` / `e` | `run` | `-p` / `--single`, `--prompt-file`, `--prompt-json`, `agent` |

## Session transcripts

- `listSessions(dir)` lists the sessions started in `dir`, newest first, with a title.
- `transcript(dir, limit?, sessionId?)` reads the newest (or named) session as `SessionMessage`
  rows: `user`, `assistant`, and `tool` rows such as `Bash: npm test`.
- `sessionSource(dir)` gives the newest session file, which the live tailer watches, and
  `parseSession(text)` turns that file's text into the same rows. A harness with no per-session
  file returns a null `sessionFile` and an empty `parseSession`. OpenCode has none of its own, so its
  plugin writes one.
- `sessionStartDir(dir, id)` is the folder a session started in, or null.
- `agentSignal(key, dir, src)` is the workspace list's working / needs you / done / idle.

Where each harness keeps its sessions:

| Harness | Store |
|---|---|
| Claude Code | `~/.claude/projects/<cwd, each non-alphanumeric character as ->/<id>.jsonl` |
| Codex | `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` (`~/.codex` by default) |
| OpenCode | `opencode session list --format json` and `opencode session export <id>`; live rows in the workspace's `.werkmeister/opencode-live/<id>.jsonl` |
| Cursor | `~/.grok/agent-host/projects/<cwd, each run of non-alphanumeric characters as ->/agent-transcripts/<id>/<id>.jsonl`, with the cwd in `sessions/<id>/meta.json` and the tokens in `sessions/<id>/usage.json` (Grok 2.x; `$GROK_HOME` moves `~/.grok`) |

## Usage reporting

`usage(name, dir)` returns a `WorkspaceUsage`: token totals (`input`, `output`, `cacheCreation`,
`cacheRead`), per-model totals, per-session totals and an estimated cost. `estUsd` is null for a
model with no known price, and `activeMinutes` is null when the harness records no timestamps.
OpenCode lists its sessions with zero tokens: reading each one's totals would take a CLI call per
session.

## Operations a harness doesn't support

An operation a harness lacks throws a `WorkspaceError` that says it is not supported, or returns the
empty value its doc names (`[]`, `null`, an idle status). It never returns `undefined`. The stub
adapter in `harness/stub/index.ts` supports nothing and still meets the contract.

## Add a harness

1. Add its id to `HARNESS_IDS` in `harness/types.ts`.
2. Add `harness/<id>/` with its `HarnessLayout`, and its `HarnessAdapter` if werkmeister reads its
   sessions. `harness/codex/` is the small case: the generic MCP layout plus Codex hooks, reusing
   `harness/claude/hooks_gen.ts`'s merge with its own file and event map. `harness/claude/` is the
   reference adapter.
3. Register it in `REGISTRY` and `ADAPTERS` in `harness/layout.ts`. Both are
   `Record<HarnessId, …>`, so the typecheck fails until it has both entries. A harness without its
   own sessions maps to `claudeAdapter`, as `mcp` does.
4. Add its row to `BUILTIN_MODELS` in `model_tiers.ts`: its built-in model per tier, `{}` for none,
   or `null` when it never takes a model.
5. Add a seed for its session store to `packages/werkmeister-core/test/harness-conformance.test.mjs`
   and its adapter to `ADAPTERS` there.

No code outside `harness/` names a harness. If a caller needs to behave differently on yours, add
a field to `HarnessLayout` or a member to `HarnessAdapter` and set it in every harness.

## Before you rely on a harness's CLI

Install or locate the harness binary and note its path and `--version`. Check every command and
flag your adapter uses with `<bin> <cmd> --help`, and every plugin API and event name with a real
plugin load (the plugin runs and the event fires). Write the version beside each fact. A fact only
the harness's docs support is unverified: mark it so, and don't build on it.

## Before a harness takes untrusted text

An issue, a PR or a scanned repo can hold text that tries to steer the model. Before your adapter sends
any, list what each headless call gives the model, and measure it with the real binary and a fake
model. Flags and docs are not enough.

- The person's config, MCP servers, connected apps and plugins.
- Shell, image and web tools, and what they can read outside the repo, environment variables included.
- The repo's instructions, skills, config and plugins.
- The same again on a follow-up turn, for an agent the model spawns, and when the session is opened in
  a terminal.

For each limit, also run the call without it and see the secret read or the text arrive. Otherwise the
check may be testing nothing.

`packages/werkmeister-core/test/real-harness-limits.test.mjs` does this for Codex and OpenCode. It needs
both programs but no login, and spends no model turns. Add your harness to it, and run every
`real-harness-*` test again when a harness's version changes, from `packages/werkmeister-core` after a
build:

```sh
WERKMEISTER_REAL_HARNESS_LIMITS=1 node --test test/real-harness-*.test.mjs
```

## Checks

From `packages/werkmeister-core`, after a build:

```sh
node --test test/harness-conformance.test.mjs
```

From the repo root, this prints nothing when no code outside `harness/` names a harness:

```sh
git grep -nE 'harness ?[!=]== ?"(claude|codex|opencode|cursor|stub)"' -- ':!packages/werkmeister-core/src/harness'
```
