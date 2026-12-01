---
"werkmeister-core": patch
"werkmeister": patch
---

`werkmeister pr gate --revert-only` runs only the gate's revert-alone row (git in a throwaway worktree, no lint, tests or containers). Grouped ICM runs now run it after each ticket commit, and research flags a ticket that renames or moves code across 10 or more files, to go last or alone.
