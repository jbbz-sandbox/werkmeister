---
"werkmeister-core": minor
"werkmeister": minor
---

`werkmeister standards check` now warns when the configured standards folder's git checkout has uncommitted changes, or commits that are not on origin, since changes to the standards go by PR (SW-1515). The check still passes, compares with what was last fetched, and fetches nothing. `checkStandards()` returns the same messages in `warnings`.
