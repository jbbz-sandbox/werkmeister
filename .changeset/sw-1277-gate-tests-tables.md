---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1277: `werkmeister pr gate --tests` now runs the exercise.md and review.md table checks when those files exist, each as its own row, so a result cell that is not exactly `PASS` or `FAIL` (or a review.md with no PASS row) fails at the gate instead of first at `pr open`, after the PR file is approved. The other PR-file checks stay skipped, and the run still needs no PR file.
