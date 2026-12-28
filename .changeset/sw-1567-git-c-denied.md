---
"werkmeister-core": patch
"werkmeister": patch
---

Every generated stage contract now says that `git -c …` is denied (in an interactive workspace it asks) and that plain `git -C <worktree> …` is the way to run git (SW-1567).
