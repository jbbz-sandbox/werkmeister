---
"werkmeister": patch
---

Inside a workspace, the Bash hook now refuses `sed -i`, `perl -pi` and shell redirects or heredocs into a code worktree, and points at the Edit and Write tools. It also refuses `git checkout -- <path>` and `git restore <path>` when the path has unstaged changes, and suggests a WIP commit. Existing workspaces get it with the upgrade, with no `workspace init` (SW-1357).
