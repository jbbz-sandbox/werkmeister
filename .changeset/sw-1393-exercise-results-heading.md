---
"werkmeister": patch
---

The generated ICM stage contracts that write `exercise.md` now say that the results table goes under its own heading (e.g. `## After the fix`), never under the `Baseline` heading. The gate skips the Baseline section, so a table left there failed `pr open` with `has no PASS row` (SW-1393).
