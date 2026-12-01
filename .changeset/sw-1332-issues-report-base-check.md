---
"werkmeister-core": patch
---

The generated `_shared/issues-report.md` now says, before filing or fixing a failure in code the change didn't touch, to run `git -C <worktree> fetch origin <base>` and `git log --oneline HEAD..origin/<base> -- <failing file>`, and to rebase and rerun first when a commit there touches the file (SW-1332).
