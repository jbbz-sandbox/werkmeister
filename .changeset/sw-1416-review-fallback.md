---
"werkmeister-core": patch
"werkmeister": patch
---

The ICM review step (feature and refactor implement, bugfix and incident exercise) now gives the review subagent a fallback when `ponytail:ponytail-review` is not installed: review `git diff` and the untracked files by hand, group findings as Must fix / Should fix / Nice to have, and say which route it took, which `review.md` records (SW-1416).
