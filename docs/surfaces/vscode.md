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

## Live activity from an ACP chat panel (experimental)

When you run Claude in an ACP chat panel instead of a terminal, a card can show what the agent is doing as it happens. ACP (the [Agent Client Protocol](https://agentclientprotocol.com)) is how editors such as Zed, and VS Code extensions such as Multicoder, talk to coding agents.

Point the panel at `werkmeister internal acp` in place of `claude-agent-acp`. The command runs `claude-agent-acp` for you and passes every message through untouched. It sends each step to the daemon, and the card shows it under the activity line: `● Edit src/a.ts`, `● Plan 2 of 5 · Write the test`, or `● Needs you: Run npm test` in the needs-you colour.

The panel still owns the session, so `/remote-control` works as it does without the relay. To run another ACP agent, name it after `--`: `werkmeister internal acp -- opencode acp`. A session started in a plain terminal shows no live line; its card updates on the five-second poll.

![The VS Code tree: three demo workspaces with their services and PRs](../images/uis/vscode-tree.png)

## Tasks

- [Run a workspace](../tasks/run-workspace.md)
- [Close out](../tasks/close-out.md)
