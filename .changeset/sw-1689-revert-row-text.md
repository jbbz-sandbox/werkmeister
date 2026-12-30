---
"werkmeister": patch
---

The gate's `revert` row says what it checked: `each of 5 commits reverts with no conflict (not built)`. The contract of a grouped run rules out `git apply --unidiff-zero` for splitting a diff, and says to build each commit alone after a split.
