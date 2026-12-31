---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1726: a session that is fixing an open PR on hold (`werkmeister pr hold`) counts toward `budget.sessions` until `pr push` or `pr hold --done` lifts the hold. Before, `werkmeister budget status`, `budget fits`, the SDK's `sessionsFull` and `/next-wave`'s launcher left it out, so one session more than the limit could start for each such PR.
