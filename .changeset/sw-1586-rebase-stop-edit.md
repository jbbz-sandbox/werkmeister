---
"werkmeister": patch
---

`werkmeister pr autosquash` and the rebase `werkmeister pr open` does on a branch behind its base no longer erase an edit you make while they run (SW-1586). Both rebased in your worktree and ran `git rebase --abort` when the rebase stopped, which reset the edit away. They now rebase in a copy, as `pr rebase` does, and move the branch only if the worktree has not changed. If it has, they say so and leave the branch as it was.
