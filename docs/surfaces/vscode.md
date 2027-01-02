# VS Code extension

## What it is

A tree view in the activity bar: every workspace, then its
services with container state and Telepresence intercepts. Source:
`packages/werkmeister-vscode`.

## Where you open it

The Werkmeister Workspaces view in VS Code's activity bar.
It polls every five seconds while visible.

## What you can do

Up, Stop, Restart, Down, Pause and Resume on a workspace,
each run as the CLI in a terminal named after the workspace; open the feature,
the PR or the issue in the browser; refresh PRs; close out or abandon a
workspace; switch to it or open it in a new window.

## Bring a workspace's terminal forward

**Open terminal** and **Continue** on a card show the terminal the workspace's session is running in, and never start a second session beside it. A link does the same from anywhere on your machine:

```text
vscode://jbbz.werkmeister-vscode/focus?workspace=<workspace name>
```

- The session runs in a terminal of this window: that terminal comes forward, even if you opened or renamed it yourself. For OpenCode and Grok, a terminal you opened or renamed is found only when VS Code's shell integration reports the workspace's folder for it.
- The session has ended, or there is none: a new terminal continues the last one.
- The session runs in another VS Code window or another app: a warning says so, and nothing starts. An extension can only see its own window's terminals.

Resuming a workspace from an agent (`claude-resume`) follows the same rules, and when two sessions run in this window it shows the one it asks for. If the one it asks for runs in the workspace's tmux session, it shows a terminal attached to that session. If it asks for one session while only another is running here, or carries a message for a running session, a warning says that the session was not opened or the message not sent. If there is a message, the warning lets you copy it. OpenCode and Grok don't record which session is running, so for them no warning says that the session was not opened.

**New Session** and **Start work** always open a new terminal.

## Review a branch commit by commit

You can review a workspace's branch before it has a PR, one commit and one file at a time. Nothing is fetched or pushed, and the workspace's folder does not have to be open.

1. When a workspace's branch has commits of its own, its card ends with a **Review commits** line and how many you have reviewed. Click it: the commits open in the card, oldest first. Commits that are only on the base branch are left out, and so are merge commits.
2. Click a commit to see its files, and a file to open its diff, read-only.
3. In the diff's title bar, **‹** and **›** open the previous and next file, carrying on into the next commit. **✓** marks the file as reviewed and opens the next one.

One review is open at a time. The list follows new commits by itself, within a few seconds. Click the line again to close it.

The checkboxes in the card's list do the same as **✓**; the one on a commit marks all its files. They are kept between sessions, on this machine. A checkbox clears by itself when that file's change is different after a fix or a rebase, so you only read what is new.

A workspace with more than one code worktree shows a heading for each repo.

The base branch is the `base:` in the workspace's PR file, else the repo's default branch, as last fetched. Changes that are not committed do not show.

## Live activity from an ACP chat panel (experimental)

When you run Claude in an ACP chat panel instead of a terminal, a card can show what the agent is doing as it happens. ACP (the [Agent Client Protocol](https://agentclientprotocol.com)) is how editors such as Zed, and VS Code extensions such as Multicoder, talk to coding agents.

Point the panel at `werkmeister internal acp` in place of `claude-agent-acp`. The command runs `claude-agent-acp` for you and passes every message through untouched. It sends each step to the daemon, and the card shows it under the activity line: `● Edit src/a.ts`, `● Plan 2 of 5 · Write the test`, or `● Needs you: Run npm test` in the needs-you colour.

For a session inside a workspace, the relay also sends the daemon your prompts, the agent's replies, each tool call's title and state, and permission requests. It does not send file contents, tool input or tool output. A tool call's title can be the full command. The daemon keeps this in memory only, up to 512 kB per session, and forgets it when it restarts. It is never written to disk or logs. The cards don't show it. To turn it off, set `acp_conversation: false` in `~/.werkmeister/config.yaml`; see [configuration](../configuration.md).

The panel still owns the session, so `/remote-control` works as it does without the relay. To run another ACP agent, name it after `--`: `werkmeister internal acp -- opencode acp`. A session started in a plain terminal shows no live line; its card updates on the five-second poll.

![The VS Code tree: three demo workspaces with their services and PRs](../images/uis/vscode-tree.png)

## Follow sessions in the Agents window

1. Run `werkmeister daemon ahp-url` and copy the address it prints.
2. Open the Agents window with `code --agents`.
3. In the command palette, run **Sessions: Add WebSocket Host...**, paste the address and give it a name.

The window lists each session that runs through `werkmeister internal acp` in a workspace, grouped by workspace, and follows it live. It is read-only: answer prompts and permission requests where the session runs. VS Code keeps the address, token included, as plain text in its `settings.json`. The token only reads these conversations. It can't start, stop or change anything. To replace it, run `werkmeister daemon ahp-url --new-token` and add the host again.

After the daemon restarts, a conversation is empty until its session says something new. With `acp_conversation: false` no sessions are listed.

## Tasks

- [Run a workspace](../tasks/run-workspace.md)
- [Close out](../tasks/close-out.md)
