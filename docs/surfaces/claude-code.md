# Claude Code

## What it is

A docked pane inside Claude Code with one compact card per
workspace, drawn from the same display model as the dashboard. Source:
`plugins/werkmeister/hooks/register.tsx`. It ships in the
[Claude Code plugin](../../plugins/werkmeister/README.md).

## Where you open it

It opens by itself when a session starts in a folder of
workspaces. If it is closed, type `/workspaces`.

## What you can do

Each card shows the agent chip (Working, Needs you, Done,
Idle) with what the agent is doing and since when, a list of everything that
needs you, the work type and task, and containers · PRs · CI · stage. The primary
action follows the state: Up, Continue, Resume, or Close out once every PR
shipped. Stop and Pause sit beside it, and `⋯` holds the rest. ＋ New session
starts a new Claude Code session in the workspace; Continue in Desktop, VS Code
or Terminal picks up the newest one where it lives. The Create tab draws the
same form as the dashboard.

![The Claude Code workspaces pane: compact cards for three demo workspaces](../images/uis/claude-code-pane.png)

## Tasks

- [Create a workspace](../tasks/create-workspace.md)
- [Run a workspace](../tasks/run-workspace.md)
- [Close out](../tasks/close-out.md)
