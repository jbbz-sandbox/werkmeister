---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1575: the generated review step has the results table added to `review.md` before the gate run that reads it. Read in order, it used to run the gate first, which failed with `has no PASS row`.
