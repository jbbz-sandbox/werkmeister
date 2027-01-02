# Harnesses

Werkmeister drives the agent harness a workspace is opened in. Claude Code is the
first and fullest; any harness that speaks MCP and reads skills works through the
host daemon. The workspace's `harness` (in `.werkmeister/workspace.yml`, set by
`--harness` on `werkmeister workspace new` / `werkmeister workspace init`, or
`WERKMEISTER_HARNESS`) decides which files `workspace init` writes and where.

| | Claude Code (plugin) | Claude Code (devcontainer) | Generic MCP harness (`harness: mcp`) | Codex CLI (`harness: codex`) | OpenCode (`harness: opencode`) | Cursor / Grok Build (`harness: cursor`) |
|---|---|---|---|---|---|---|
| Instructions file | `AGENTS.md`, plus a one-line `CLAUDE.md` holding `@AGENTS.md` | same | `AGENTS.md` | `AGENTS.md` | `AGENTS.md` | `AGENTS.md` |
| Skills | `.claude/skills/w9r-*` | `.claude/skills/w9r-*` | `.agents/skills/w9r-*` | `.agents/skills/w9r-*` | `.agents/skills/w9r-*` | `.agents/skills/w9r-*` |
| Subagents | `.claude/agents/w9r-*` | `.claude/agents/w9r-*` | none | none | none | none |
| Question tool (stage human checks) | `AskUserQuestion` | `AskUserQuestion` | none: a numbered plain-text block | none: a numbered plain-text block | `question` | none: a numbered plain-text block |
| MCP server | plugin `.mcp.json` | daemon over `host.docker.internal` | daemon, registered by you | daemon, via `.codex/config.toml` | `opencode.json` | `.cursor/mcp.json` |
| Hooks | `.claude/settings.json` | same | **unavailable** | `.codex/hooks.json` | `.opencode/plugins/werkmeister.js` (partial) | `.cursor/hooks.json` |
| Session tools and Workspaces pane | yes | yes | no | yes | yes (limited) | yes, except sending (Grok 2.x) |

Details for the rows above:

- **Instructions file.** Werkmeister writes the workspace context to `AGENTS.md` for every harness. Claude Code also gets a `CLAUDE.md` that holds only `@AGENTS.md`: Claude Code reads `AGENTS.md` by itself only when no `CLAUDE.md` sits in the folder or above it (a features root often has one), while the import loads on every version. A workspace made before this change moves over on its next `werkmeister workspace init`: `AGENTS.md` gets the content, `CLAUDE.md` becomes the import, and any `## Handoff Notes` in the old file are kept as a note.

- **MCP server.** Claude Code (plugin): the plugin's `.mcp.json` (`werkmeister internal mcp`, a stdio proxy to the daemon). Claude Code (devcontainer): `http://host.docker.internal:3002/mcp` with the workspace token, registered by `postCreateCommand`. Generic MCP harness: the daemon at `http://127.0.0.1:3002/mcp`, registered by you (below). Codex CLI: the daemon, registered by `workspace init` in `.codex/config.toml` (below). OpenCode: `mcp.werkmeister` in the workspace's `opencode.json`, written by `workspace init`. Cursor: `mcpServers.werkmeister` in the workspace's `.cursor/mcp.json`, written by `workspace init` with the workspace token ([Cursor](#cursor-grok-build)).
- **Hooks.** Claude Code: session start, standards gate, PR guard, agent state, auto-stop. Generic MCP harness: `workspace init` and `werkmeister feature up` print `hooks: unavailable on mcp (…)`, the `hooks` MCP tool returns `hooks: "unavailable: …"`, and `AGENTS.md` carries the note. Codex CLI: the same hooks; see [Codex](#codex) for what differs. OpenCode: standards gate, PR guard and agent state; session-start context and auto-stop do not run (no such OpenCode events), and `workspace init` prints `hooks: partial on opencode (…)`. Cursor: the same hooks as Claude Code, in `.cursor/hooks.json`; Grok runs them once the folder is trusted ([Cursor](#cursor-grok-build)).
- **Session tools** (`claude-transcript`, `claude-send`, `claude-resume`, `refine-prompt`, `pr-reconcile`) **and the Workspaces pane.** Generic MCP harness: the daemon still lists them, but they answer for Claude sessions only. Whatever the workspace's harness, `refine-prompt` and `pr-reconcile` run on [the machine's default](#the-machines-default-harness). Codex CLI: yes, from `~/.codex/sessions` ([Sessions](#sessions)). OpenCode: yes, over `opencode run`; the dashboard's live chat tail reads rows the plugin writes to `.werkmeister/opencode-live/`, and token totals read as zero. Cursor: `claude-transcript`, usage and the dashboard's live chat tail read Grok 2.x sessions, `claude-resume`, Continue and New Session open `grok`, and the card reads the hooks' agent state; `claude-send` is not supported.

Examples of a generic MCP harness: GitHub Copilot CLI. Codex and Cursor have their own
harnesses with hooks (`harness: codex`, `harness: cursor`).

## The machine's default harness

Some calls belong to no workspace: refining a prompt, filling the create form from an issue,
`werkmeister machine detect --assist`, PR reconcile, and the terminal VS Code opens at the
workspaces root. They run on the machine's default harness, which is Claude Code unless
`~/.werkmeister/config.yaml` names another:

```yaml
harness: codex      # claude (the default), codex or opencode
```

It doesn't change workspaces: each one follows its own `harness:`, and a new one still starts on
Claude unless told otherwise. `werkmeister machine setup` asks for the default when `claude` is not on
PATH and another harness is. A running daemon follows an edit at the next call. An unknown name
prints a warning and uses Claude; `werkmeister machine config --check` reports it too.

| | Claude Code | Codex | OpenCode | Cursor |
|---|---|---|---|---|
| Refine, issue forms | yes | yes | yes | no |
| `detect --assist` | yes | yes | yes | no |
| PR reconcile | yes | yes | no | no |
| What it needs | the Claude Agent SDK, which a normal install brings | the `codex` CLI (checked on 0.166.0) | the `opencode` 2.x CLI | |

`harness: mcp` has no CLI of its own to ask, so it uses Claude Code. When a question fails, the error
says why, and a missing install names how to get it. `--assist` then keeps the scan's guesses.

Without Claude, `npm install -g werkmeister --omit=optional` leaves out the Claude Agent SDK and its
~240 MB binary.

`--assist` reads a repo you may not trust, so its question is cut off from your setup and the repo's:

- **Claude Code** loads no settings, plugins or MCP servers, and reads only inside the repo.
- **Codex** ignores your `config.toml` and rules, so none of your MCP servers start, and turns off
  plugins, browser and computer use, web search, and the apps connected to your ChatGPT account.
  The repo's `AGENTS.md` and skills are left out too; your own `~/.codex/AGENTS.md` still applies.
  It can't write, and it reads only the repo and system files such as those in `/usr` and `/etc`, not
  the rest of your home folder. It sees only basic environment variables such as `HOME` and `PATH`, not
  your tokens.
- **OpenCode** gets only its read, glob and grep tools, and ignores the repo's own config and plugins.
  It is refused a path outside the repo, but not a symlink in the repo that points there. It keeps your
  model and login.

Refine and the issue forms can carry text from an issue, and a PR-reconcile chat holds text from the
PR's author. Other people can write both, so there Codex has the same limits as `--assist`, with no
shell and no opening of local images either: it can't read your files. OpenCode answers refine and the
issue forms with every tool denied. An open `codex` can't be limited that way, so Continue in Terminal
refuses for a PR-reconcile chat on Codex; carry on in the dashboard's chat panel.

On Claude Code every turn of a PR-reconcile chat runs with Bash, Edit, Write and NotebookEdit blocked
and none of your MCP servers. So does the terminal window that Continue in Terminal opens for it; the
VS Code launcher can't open one.

On Codex all these calls ignore `config.toml`, so a model or provider set there is not used. Nor is
`cli_auth_credentials_store`: if that keeps your login in the system keychain, Codex may say you are
not logged in.

On Claude Code refine, the issue forms and filling in a new workspace from its issue load no settings,
plugins or MCP servers, so a login or provider set in `~/.claude/settings.json` is not used there.

For every question, OpenCode's free hosted models are off, so your text never goes to a service you
didn't choose. With no provider connected it answers `No model is available`: run `opencode auth login`.

For every question on OpenCode, none of the MCP servers in your config start. Your own OpenCode plugins
still load. In `--assist`, OpenCode follows a symlink in the repo that points outside it, so don't run
it on a repo you don't trust until that is fixed.

## Connecting a generic MCP harness

1. **The daemon must be running.** `werkmeister daemon status` says whether it is;
   `werkmeister machine setup` installs it as a launchd agent on macOS or a systemd user unit on Linux (`werkmeister daemon install`
   is the same step). The daemon refuses a request with no `Authorization` header on
   every bind (a container's request reaches a loopback bind from 127.0.0.1 too),
   so every harness sends a token: the workspace's `.werkmeister/token`, which scopes it to
   that workspace.
2. **Create the workspace for that harness:**

   ```bash
   werkmeister workspace new my-feature --harness mcp --repos app --services backend
   ```

   `workspace init` writes `AGENTS.md`, projects the skills into `.agents/skills/`,
   and prints `hooks: unavailable on mcp (a generic MCP harness has no hooks adapter; use harness: codex for Codex)`.
   Re-running `werkmeister workspace init --harness mcp` on an existing workspace
   switches it; delete the old `CLAUDE.md` and `.claude/` by hand.
3. **Register the server in the harness.** The URL is `http://127.0.0.1:3002/mcp`
   (`overrides.mcp_port` in `~/.werkmeister/config.yaml` or `WERKMEISTER_MCP_PORT`
   changes the port).

   - Codex CLI: use `harness: codex` ([Codex](#codex)), which writes this registration for you
     and adds the hooks. To register by hand, put it in the workspace's `.codex/config.toml`
     (Codex reads it once the folder is trusted) and start Codex with the workspace's token,
     `WERKMEISTER_MCP_TOKEN=$(cat .werkmeister/token) codex`:

     ```toml
     [mcp_servers.werkmeister]
     url = "http://127.0.0.1:3002/mcp"
     # The workspace token scopes the session to this workspace; unset, Codex skips the server.
     bearer_token_env_var = "WERKMEISTER_MCP_TOKEN"
     # Headless `codex exec` refuses tools that write unless the server is pre-approved,
     # and its 300 s default cuts off a first `up` while the worktree installs.
     default_tools_approval_mode = "approve"
     tool_timeout_sec = 1800
     ```

     A global registration (`codex mcp add werkmeister --url http://127.0.0.1:3002/mcp`,
     which writes `~/.codex/config.toml`) sends no token, so the daemon refuses it (step 1).

   - Cursor: use `harness: cursor` ([Cursor](#cursor-grok-build)).

   - GitHub Copilot CLI: `/mcp add`, type HTTP, the same URL, with the header
     `Authorization: Bearer <contents of .werkmeister/token>`.

   A harness running **inside a container** sends the same token:
   `Authorization: Bearer $(cat .werkmeister/token)` (Codex: `bearer_token_env_var`),
   which scopes it to that one workspace. The devcontainer `workspace init` generates
   does this for Claude Code, and only on a `harness: claude` workspace: on `mcp`, `codex`,
   `opencode` and `cursor` it writes none and removes one it generated before.
4. **Skills.** Codex reads `.agents/skills` from the repository root. A harness that
   reads another directory can point at it or copy it; `werkmeister skills check`
   and `werkmeister skills sync` keep the projected copy fresh wherever the layout puts it.
5. **Work as usual.** `AGENTS.md` routes the session exactly as `CLAUDE.md` would;
   the daemon's tools create workspaces, bring features up and open PRs
   (`create-workspace`, `up`, `workspace-pr`). What the hooks did for Claude Code
   is yours to do by hand on this harness: nothing injects the notes at session
   start, nothing gates a first edit behind the standards, nothing blocks a PR
   opened any way but `werkmeister pr open`, and the Workspaces pane shows the
   session as idle because no agent-state hook reports it.

## The agent-state record

Every harness's hooks call `werkmeister internal agent-state`, which keeps one record per
session in `.werkmeister/sessions/<session id>.json`: busy or idle, the open tool
call, running subagents, and what the session is waiting on the person for (a question, a
permission or a plan). One file per session means a second session, a headless wake turn or a
subagent can't overwrite another session's ask. A busy session silent for 30 minutes with no
open process reads as **Session gone**. werkmeister-core's `workspaceState` builds the card's
phase, activity and Needs-you list from these records and the workspace's other facts.

On Claude Code the hook also listens to `PermissionRequest`, `PermissionDenied`,
`PostToolUseFailure`, `SubagentStart`, `SubagentStop` and `StopFailure`. New workspaces get them
from `workspace init`. For an existing one, run `werkmeister machine migrate`: it rewrites a
workspace's agent-state hooks when any of these events is missing. Until then the card still
works from the older events, without subagent activity.

## Codex

`harness: codex` is the generic MCP layout plus Codex's hooks.

1. **Create the workspace for Codex:** `werkmeister workspace new my-feature --harness codex …`,
   or `werkmeister workspace init --harness codex` on an existing one (delete the old
   `CLAUDE.md` and `.claude/` by hand). `workspace init` and `werkmeister feature up` write:
   - `.codex/hooks.json`: the session-start hook (notes on jit, a gate reset on ICM), the standards gate, the PR guard,
     agent state and, while `auto_stop` is on, the session-end stop. Hand-added entries
     are kept, like `.claude/settings.json`.
   - `.codex/config.toml`: the werkmeister MCP server at the loopback daemon, with
     `default_tools_approval_mode = "approve"` and `tool_timeout_sec = 1800` (why: step 3
     above), and `bearer_token_env_var = "WERKMEISTER_MCP_TOKEN"`. A `.codex/config.toml`
     you wrote yourself (no werkmeister header) is left as it is, with a warning.
2. **Trust the folder and its hooks, once per workspace.** Codex reads a project's
   `.codex/` only when the folder is trusted (its first-open prompt, or
   `[projects."<path>"] trust_level = "trusted"` in `~/.codex/config.toml`), and runs a hook
   only after `/hooks` has approved it. A werkmeister upgrade that changes a hook command
   asks again. Headless `codex exec` can pass `--dangerously-bypass-hook-trust` instead.
   Werkmeister never writes `~/.codex`.
3. **Start Codex with the workspace's token:**
   `WERKMEISTER_MCP_TOKEN=$(cat .werkmeister/token) codex` (or `codex exec …`). The tools
   are pre-approved and the daemon refuses a call with no token; the workspace token
   scopes the session to this workspace's tools, and the
   `werkmeister` CLI it runs reads the same variable. The daemon issues
   `.werkmeister/token` only for a workspace under the workspaces root.
   Without the variable, Codex 0.166 skips the server silently: no werkmeister tools,
   rather than machine-wide ones.

What differs from Claude Code:

- Codex edits files through `apply_patch`, so the gate matches `apply_patch` and reads
  the paths from the patch.
- Codex has no `Notification` event: its approval prompts arrive as `PermissionRequest`,
  which marks the session needs-you.
- A paused workspace denies each tool call but cannot end the turn: Codex rejects
  `continue: false` on `PreToolUse`.
- Codex's `SessionEnd` also fires after 30 minutes idle, so with `auto_stop` on the
  feature stops then. Its hook gets at most 3 s.

### Sessions

The session tools and the Workspaces pane follow the workspace's `harness:`. The
tools keep their `claude-*` names.

- **Where sessions come from.** Codex files sessions by date under `~/.codex/sessions`
  (`$CODEX_HOME/sessions`); werkmeister reads each rollout's first line and keeps the ones
  whose recorded `cwd` is the workspace folder. Transcript rows are your messages, Codex's
  replies and one line per tool call; the AGENTS.md and environment context Codex injects
  are left out.
- **`claude-send`** runs `codex exec -- <message>` in the workspace, or
  `codex exec resume <id> -- <message>` to continue the newest session. Both pass
  `-c sandbox_mode="workspace-write"` (`read-only` in a PR-reconcile chat), so a `sandbox_mode` in `~/.codex/config.toml` never
  widens a headless turn. Codex takes no tool allow or deny list on the command line, so an
  unattended turn relies on the PreToolUse gate in `.codex/hooks.json`; the refused-calls
  list a waited turn returns is always empty.
- **Working / Needs you / Done** comes from the agent-state hook, else from the session's
  last line, as on Claude Code. Codex sends none of the agent-state events (PermissionDenied,
  subagents, StopFailure), so its card shows no subagent activity.
- **`claude-resume`** and the pane's Continue / New Session open
  `codex` with the workspace's token, as above (`resume <id>`, `resume --last`).
- **Usage** sums each session's last `token_count`. The USD estimate uses the
  built-in rates; a row in `~/.werkmeister/model-pricing.yaml` overrides them.
- **Not on Codex:** the resume nudge's open-session check and the `pr watch` wake still look for
  Claude sessions only. Calls with no workspace (refining a prompt, PR reconcile) ask Claude Code
  unless Codex is [the machine's default](#the-machines-default-harness).

**CLI, not the SDK.** The adapter runs the `codex` CLI. `codex exec --output-schema` with
`-o` already returns a structured answer, the `@openai/codex-sdk` package wraps the same
binary and would be a new dependency, and the shared turn runner spawns a binary anyway.
The SDK also brings a second `codex` binary (about 400 MB) and saves a session for every question,
which the CLI's `--ephemeral` avoids.
The user's own `codex` keeps their login. Codex sends the schema in strict mode
(every object closed, every property required), so a free-form JSON answer travels as a
string in `result` and is parsed from there.

## OpenCode

1. Install OpenCode 2.x with its v2 installer (`--no-modify-path` leaves your shell profile alone;
   the binary lands in `~/.opencode/bin/opencode`). The opencode.ai/install script installs 1.x,
   and `brew install opencode` builds from source where no bottle exists. Then log in to a model
   provider once with `opencode auth login`, run in a real terminal: it is an interactive picker and
   saves nothing when run without a TTY (an agent's shell, a `!` prompt). Then check the login
   with one turn: `opencode run --standalone --model <provider/model> "say ok"`. `opencode auth list`
   can show a provider as stored while every turn fails with 401.
2. Create the workspace for it: `werkmeister workspace new my-feature --harness opencode …`
   (or `harness: opencode` in `workspace.yml`, or `WERKMEISTER_HARNESS=opencode`). `workspace init`
   writes `AGENTS.md`, `.agents/skills/`, the plugin `.opencode/plugins/werkmeister.js` and the
   `werkmeister` MCP server in `opencode.json` (other keys in an existing file are kept; a file that
   isn't plain JSON is left alone with a warning).
3. Run `opencode` in the workspace folder. The plugin loads on OpenCode 1.x and 2.x (it exports both
   plugin APIs) and sends each tool call, prompt and session event to `werkmeister internal gate`,
   `pr-guard` and `agent-state`, so the Workspaces pane shows working / needs you / done.
4. A `model:` in `workspace.yml` reaches headless turns (`claude-send` on this workspace) only in
   OpenCode's `provider/model` form; a Claude alias like `sonnet` is left to OpenCode's own config.
   A tier resolves through `models.opencode` (built-in frontier: `anthropic/claude-opus-5-5`); Codex
   has no built-in tiers, so set `models.codex.<tier>` in `~/.werkmeister/config.yaml` (configuration
   § `~/.werkmeister/config.yaml: models`).

`opencode.json` also gets werkmeister's MCP server with this workspace's token
(`Bearer {file:.werkmeister/token}`), and `permission.bash` deny rules for shared infra, other
workspaces, global installs and `gh pr merge` (the list Claude's unattended turns get). They hold in
your own OpenCode sessions in the workspace too; run those commands from a terminal.

Checked on OpenCode 2.2.5: it loads the plugin through its V2 `setup`; its shell tool is
`shell` and its file tools `write` / `edit` pass `path`; a turn ends with
`session.execution.succeeded`, which the plugin sends as Stop. A headless `opencode run` exits before
that Stop call finishes, so for turns werkmeister started (`claude-send`) the card reads done from the
turn runner instead. `session export <id>` gives the transcript. The permission-prompt event name
(needs you) is from OpenCode's docs and not yet seen on 2.2.5. OpenCode 2.6.7 on Linux passed the same
check end to end: the plugin load, two turns on one session, a refused `gh pr merge`, the Stop event
and the transcript.

The browser dashboard's chat follows a session live: your message, each finished block of reply text,
and each tool call when it starts. The plugin writes these rows to
`.werkmeister/opencode-live/<session id>.jsonl` (git-ignored, removed when the session is deleted). It
needs OpenCode 2.x and a plugin written by this version, which `workspace init` and
`werkmeister feature up` do. A session already under way shows its messages from then on. Event names
checked on OpenCode 2.6.7.

OpenCode has no session-end event: a session quit mid-turn reads as working until its record goes
stale (24 h), and auto-stop does not run.

**CLI, not the SDK.** A question with no workspace runs `opencode run --standalone --archived
--format json`, which leaves nothing in your session list. `@opencode-ai/sdk` (1.19.6) does not work
with OpenCode 2.x. Flags and events checked on OpenCode 2.6.7.

## Cursor (Grok Build)

Cursor is now Grok Build, and its CLI is `grok` (aliases `agent` and `gork`; it replaces
`cursor-agent`).

1. Install it with `curl -fsSL https://x.ai/cli/install.sh | bash`, then sign in once in a real terminal.
2. Create the workspace for it: `werkmeister workspace new my-feature --harness cursor …` (or
   `harness: cursor` in `workspace.yml`, or `WERKMEISTER_HARNESS=cursor`). `workspace init` writes
   `AGENTS.md`, `.agents/skills/`, the hooks in `.cursor/hooks.json` and the `werkmeister` MCP server
   in `.cursor/mcp.json` (other servers and keys in an existing file are kept; a file that isn't plain
   JSON is left alone with a warning). On an existing workspace, delete the old `CLAUDE.md` and
   `.claude/` by hand.
3. Trust the folder once: `grok --trust` in it (or `/hooks-trust` in a session, per Grok's docs).
   Until then Grok loads only `.cursor/mcp.json`: no `AGENTS.md`, skills or hooks. Werkmeister never
   writes `~/.grok`, where Grok keeps the trusted folders.
4. Run `grok` in the workspace folder; Continue, New Session, Start work and `claude-resume` open it
   there. It also works in a code worktree (`code/<repo>`). Grok reads its setup only from the git
   repo it starts in, and each worktree is a repo of its own, so `workspace init` and
   `werkmeister feature up` give each one a copy: the MCP server in `.cursor/mcp.json`, the hooks in
   `.grok/hooks/werkmeister.json`, and a rule in `.grok/rules/werkmeister.md` that tells Grok to read
   the workspace's `AGENTS.md` and where its skills are (they don't load as Grok skills there). Trust
   each worktree once too; until then it loads only the MCP server.

`.cursor/mcp.json` holds the workspace token itself, so git ignores it on the record branch and in each
worktree, where a `.gitignore` beside the files names only werkmeister's own. A file git would still see
(the repo tracks it, or has its own `.gitignore` in that folder) is not written, and init says so. A
container that mounts the worktree can read the token, and an image built from the worktree holds it
unless `.dockerignore` leaves `.cursor` out.

The hooks are Claude Code's matcher groups with `"version": 1`, which Grok runs with no setting:
session-start context, standards gate, PR guard, agent state and auto-stop. A Cursor build from
before the rename runs only Cursor's own flat hook entries, so the hooks do not run there. The
standards gate also reads the file from `path` and the PR guard knows Grok's shell tool names
(`run_terminal_command`, `run_terminal_cmd`, `Shell`), since Grok passes its own tool names to hooks.

Sessions: Continue opens `grok --continue` (the folder's last session), `claude-resume` opens
`grok --resume <id>`, and New Session and Start work open a fresh `grok`. The Workspaces card's state
comes from the hooks. `claude-transcript`, usage and the dashboard's live tail read what Grok 2.x keeps
under `~/.grok/agent-host/` (`$GROK_HOME` moves `~/.grok`), for sessions started in the workspace or a
code worktree. Older builds (Grok 1.x) keep sessions elsewhere, so theirs don't show. Messages carry no times, so
active minutes read as unknown. Grok records no cost: the dollar figure uses the built-in `grok-4.7`
rates, without the higher rate for prompts over 200K tokens, and a row in
`~/.werkmeister/model-pricing.yaml` overrides them. Werkmeister can't send to a Grok session yet:
`claude-send` says so, and when a PR needs work `werkmeister pr watch` reports that it could not resume
the session, so continue it yourself. Model tiers don't apply: a cursor workspace records no model, so
Grok uses its own default. A `model:` that is a Grok model id (not a tier name) reaches `grok -m`.

Checked on Grok 1.0.116: `grok --help` lists `--trust`, `--continue`, `--resume`, `-m` and the
headless `-p`; `grok inspect` loads `.cursor/mcp.json` in an untrusted folder, and in a trusted one
also `AGENTS.md`, the `.agents/skills` skills and the `.cursor/hooks.json` matcher groups (not
`PermissionRequest`); `grok mcp list-tools werkmeister` lists the daemon's tools with the literal
token. A signed-in headless run (`grok -p`) sent Claude Code's hook fields (`hook_event_name`,
`tool_name`, `tool_input`, `cwd`) with Grok's own tool names: an edit arrives as `search_replace`
with an absolute `file_path` and still matches `Edit|Write`, a shell command as
`run_terminal_command`, and an interrupted turn ends with `Stop`, not `StopCancelled`. From
Grok's docs only, not yet seen in a run: `run_terminal_cmd`, `Shell`, the `path` field, `StopCancelled`,
`StopFailure` and `/hooks-trust`.

## Adding a harness adapter

The steps, the contract every harness meets and the conformance suite are in
[Adding a harness](extend/adding-a-harness.md).
