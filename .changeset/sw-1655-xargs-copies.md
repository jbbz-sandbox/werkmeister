---
"werkmeister": patch
---

The shell edit guard now refuses a `cp` or `mv` whose destination `xargs` fills in (`ls src/*.ts | xargs -I{} cp x.ts {}`) when it runs in a code worktree.
