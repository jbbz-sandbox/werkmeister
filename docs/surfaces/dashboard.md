# Dashboard

## What it is

A localhost web page with one card per workspace: agent state,
containers, PRs and CI, the workflow stage, and the lifecycle buttons. Tabs for
creating a workspace, reviewing open pull requests, infra health and the
feature-selector links. Source: `apps/werkmeister-dashboard`.

## Where you open it

`werkmeister internal dashboard`, or the server `werkmeister infra connect`
keeps on port 3001. From a Claude Code session, the `open-workspaces-ui` tool
opens the same page in your browser.

## What you can do

Per card: Up, Stop, Pause, Resume, Restart, Down, Close
out, open in VS Code, logs and usage, and a chat panel for the workspace's
Claude session. The New workspace tab fetches the fields from the issue and
creates the workspace through the same CLI command the terminal wizard runs.

![The workspaces dashboard: three demo workspace cards, one of them asking a question](../images/uis/dashboard.png)

![The New workspace tab: the create form, with the issue field that fills the rest](../images/uis/dashboard-form.png)

## Tasks

- [Create a workspace](../tasks/create-workspace.md)
- [Run a workspace](../tasks/run-workspace.md)
- [Close out](../tasks/close-out.md)
