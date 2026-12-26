---
"werkmeister": patch
---

`werkmeister pr open` now runs a service's `regenerate:` in a temporary copy of the code worktree. An edit you make in the worktree while it runs is no longer committed and pushed, or erased when the command fails: `pr open` stops, keeps your edit, undoes its rebase and says the worktree changed, so a rerun regenerates again. A commit you make meanwhile also stays. After a commit, or an edit to a file the base changed too, the rebase stays as well, and the message says to regenerate by hand.
