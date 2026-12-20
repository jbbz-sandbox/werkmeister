# Workspace repos under `code/`, plus a multi-root editor file

## Why

Every workspace root is a worktree of `sandbox-workspace`. The repo worktrees sit
inside it, each with its own line in the root's managed `.gitignore`. Editors
that open the root see only the root repo and skip what it ignores, so you can't
diff a repo's uncommitted changes there. Each repo also needs its own ignore
rule, and the rule set changes whenever a repo is added or removed.

## Goals

- Every repo worktree lives in `code/<repo>`, covered by one `/code/` ignore rule.
- Opening one file in VS Code, Cursor or Windsurf shows every repo's
  uncommitted changes, with no setup per machine.

## Non-goals

- Claude Code desktop's Changes pane and PR features. They only read the git
  repo of the session's own folder, so no layout of a workspace with several
  repos can fix that. File a feature request with Anthropic instead.
- JetBrains, which finds repos itself and offers to register them.
- Any change to the record branch, the root worktree or the ICM `stages/` layout.

## Anti-goals

- Breaking workspaces that already exist with repos at `<root>/<repo>`.
- Settings to maintain per editor.

## Approaches considered

1. **Root is a plain folder until close-out** (repos under `code/`). The test
   showed this doesn't help: VS Code only scans one level deep and Claude
   desktop only reads the session folder's own repo. It also takes the record
   branch away mid-run from about 15 files that read it.
2. **Record worktree in a subfolder, root a plain folder.** It has the same scan
   problem as 1, and it moves ICM's `stages/` out of the root.
3. **Chosen: repos under `code/`, root unchanged, plus a `.code-workspace` file.**
   Tested on 2026-12-19 with a root repo ignoring `/code/` and a multi-root file
   listing the root and each `code/<repo>`. VS Code showed all three repos,
   each with its own uncommitted edits.

## Design

- **Repo location.** New workspaces create each worktree at `code/<repo>`
  (`createWorktree` callers). About 21 places build `<root>/<repo>` paths today.
  Route them all through one helper that returns `code/<repo>` when that exists
  and `<root>/<repo>` otherwise.
- **Gitignore.** `writeWorkspaceGitignore` writes `/code/` in place of one line
  per repo. Existing workspaces keep their per-repo lines until they are
  reconciled, and both forms may appear together.
- **Editor file.** Werkmeister writes `<workspace>.code-workspace` at the root,
  rewritten wherever the managed `.gitignore` is rewritten (it reacts to the same
  repo-set changes). It lists `{ "name": "workspace", "path": "." }` and then one
  folder per repo. It is tracked on the record branch.
- **Docs.** Update the workspace layout docs and the root README template, and
  tell people to open the `.code-workspace` file.

## Builder's calls (mine, flag if wrong)

- Existing workspaces are not moved. Only new workspaces use `code/`; the path
  helper reads both locations.
- The editor file is committed, not ignored, so it shows in the record and on
  other machines.
- The folder is named `code/`.
