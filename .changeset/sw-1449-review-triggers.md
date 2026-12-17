---
"werkmeister": patch
---

In a JIT workspace, "review this", "code review", "review the last commit" and "review my PR" now go to `w9r-review`, which loads the standards and decision notes and then runs `w9r-ponytail-review` for the quality pass; the vendored `w9r-ponytail-review` description no longer lists those phrases (SW-1449).
