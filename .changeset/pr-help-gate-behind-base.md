---
"werkmeister": patch
---

`werkmeister pr --help` now says on the `gate` line that a branch not yet pushed, behind its base but able to rebase with no conflict and no generated file changed on both sides, passes the base row with a note, and that `pr open` does the rebase and reruns the tests.
