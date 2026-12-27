---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1529: A `werkmeister feature up --service` or `werkmeister pr gate` / `pr open` start that waits for capacity now says when the wait begins who holds the budget, what the start needs against what is free, and whether the Mac's load is the cause, beside the longest wait. `feature up --service` waits up to 20 minutes instead of 10 before it exits 75 and stays queued.
