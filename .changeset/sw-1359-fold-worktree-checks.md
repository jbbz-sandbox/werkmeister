---
"werkmeister-core": patch
"werkmeister": patch
---

The two checks that a name is one of the workspace's own worktrees are one function now, carrying the checks of both. So `werkmeister pr push`, `pr autosquash` and `pr rebase` also refuse a worktree folder that is a symlink leading out of the workspace, and every `pr` step skips a PR file whose `worktree:` starts with a dot. `werkmeister issue ready` and `issue search` share one project lookup (SW-1359).
