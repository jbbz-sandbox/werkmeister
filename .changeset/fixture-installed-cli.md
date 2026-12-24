---
"werkmeister": patch
"werkmeister-core": patch
---

`.werkmeister/bin/with-fixture-workspace` now works in a workspace with no werkmeister worktree: it runs the installed CLI there, so an app repo can prove its own ICM workflow or services.yaml fragment. File flags (`--workflow`, `--fragment`, `--services` and the rest) take a file in any of the workspace's worktrees; a path outside them is refused by name, and so is a relative path found in several worktrees, unless the running build's own worktree has it. `--exec-runs` still needs a werkmeister worktree. The script also finds a werkmeister worktree under `code/`. Run `werkmeister workspace init` to regenerate the script in an existing workspace.
