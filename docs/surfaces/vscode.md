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

![The VS Code tree: three demo workspaces with their services and PRs](../images/uis/vscode-tree.png)

## Tasks

- [Run a workspace](../tasks/run-workspace.md)
- [Close out](../tasks/close-out.md)
