---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1310: `pr gate --tests` now checks that the branch can be pushed, with the same `git push --dry-run` and message as `pr gate`. Missing access shows in the implement stage instead of first at `pr open`. A failed check makes the gate red, but lint and the tests still run and their pass is kept.
