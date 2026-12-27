---
"werkmeister": patch
---

SW-1601: in a new `bugfix` or `incident` workspace, the stage contracts run the full `werkmeister pr gate --tests` once, in `03_exercise` after the last review round, instead of in `02_fix` before the review. `exercise.md` now records its result.
