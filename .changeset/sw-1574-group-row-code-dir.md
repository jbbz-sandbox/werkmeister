---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1574: the `group` row of `werkmeister pr gate` and `pr open` reads the commits of a worktree under `code/`. It looked beside `code/`, could not read them and passed with a warning, so a `group:` ticket with no commit, or an empty one, went unreported.
