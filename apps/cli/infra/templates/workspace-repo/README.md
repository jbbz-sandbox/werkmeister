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
- `<workspace>.code-workspace`: a multi-root editor file listing the workspace root and each repo.

Each repo's worktree sits in `code/<repo>`, which the workspace's `.gitignore` leaves out of the record branch
with one `/code/` rule. (A workspace created before the `code/` folder keeps its worktrees at the root.)

`main` holds only this scaffold, so feature branches carry nothing unrelated.

## Seeing every repo's changes

Open `<workspace>.code-workspace` in VS Code, Cursor or Windsurf. Source Control then shows each repo's
uncommitted changes in its own section. The Claude Code desktop Changes pane shows only the repo of the
session's folder, so it cannot follow a workspace that spans several repos.
