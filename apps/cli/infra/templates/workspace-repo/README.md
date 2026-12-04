# werkmeister-workspace

The workspace-root repo for werkmeister workspaces.

`werkmeister workspace new` creates each workspace as a **git worktree of this repo** on a
`<user>/<workspace-name>` branch, the same branch name the repo worktrees inside it use.
`werkmeister machine setup` keeps a clone of it under your repos root.

## What lives on a feature branch

Everything durable about a workspace, versioned and pushable:

- `.werkmeister/workspace.yml`: the workspace's input config.
- `.werkmeister/notes/`: findings, decisions, attempts and handoffs.
- The generated context and `.claude/` files werkmeister projects into the workspace.

`main` holds only this scaffold, so feature branches carry nothing unrelated.
