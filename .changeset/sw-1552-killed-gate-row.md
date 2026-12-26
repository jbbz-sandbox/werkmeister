---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1552: when `werkmeister pr gate` or `pr open` is stopped or killed, the test run it started in the container ends too, and `werkmeister budget status` no longer shows it as a run in flight.
