---
"werkmeister-core": patch
"werkmeister": patch
---

ICM stage contracts: when a decision rests on a hand-off (a `!` command, a host or browser check), the contract now says to ask that hand-off first, alone, in its own question-tool call with the exact command, and to ask the decisions that depend on it only after its result is in; other decisions may stay in one batch (SW-1371).
