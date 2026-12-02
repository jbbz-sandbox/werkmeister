---
"werkmeister-core": minor
"werkmeister": minor
---

`werkmeister pr gate` and `pr open` now save each code worktree's uncommitted changes, untracked files included, to `refs/werkmeister/wip/<workspace>/<time>` in its source repo before any row runs, without touching the worktree or its index, and print the ref in a `snapshot` row; the last 5 per workspace are kept (SW-1350).
