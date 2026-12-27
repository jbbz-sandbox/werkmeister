---
"werkmeister": patch
---

`werkmeister pr rebase` (and `pr rebase --autosquash`) now rebases in a temporary copy of the code worktree. An edit you make in the worktree meanwhile is no longer amended into a commit while `regenerate:` runs, or erased when the rebase stops: the command fails, keeps your edit or commit, leaves the branch where it was and says to commit and rerun. A new file that `regenerate:` makes, which no commit takes, is now named in the output instead of being left in the worktree.
