---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1576: `werkmeister pr gate` and `pr open` say a test row was killed twice, probably out of memory, when its first run and its automatic retry both end with exit 137, and exit 1. When the row's container stopped with it, they read `retry later (no capacity)` and exited 75, so people reran a row that was killed again. A row whose container werkmeister itself stopped still asks for a rerun.
