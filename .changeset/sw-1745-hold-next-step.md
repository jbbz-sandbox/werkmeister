---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1745: the review message from `werkmeister pr watch`, and `werkmeister pr hold` itself, now name the step that fits the change: for a new commit, `git push` and then `werkmeister pr hold <repo> --done`; for a rewrite (an amend, a fold, a rebase), `werkmeister pr push`. Before, they named `pr push` first, which refuses a new commit.
