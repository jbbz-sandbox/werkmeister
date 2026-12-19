---
"werkmeister-core": patch
---

The PR gate now runs the repo's `format:` command on the branch's changed files before its lint row, so a file edited after the last manual format run no longer fails lint and costs a full gate rerun (SW-1496). `pr gate --tests` names the files it rewrote and leaves them in the tree for the commit. `pr gate` and `pr open` fail the `format` row with that list and stop before lint and the tests, so the rewrite gets amended into the ticket's commit. A repo with no `format:` gets no format step, as before.
