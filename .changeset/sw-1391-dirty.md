---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1391: `with-fixture-workspace --dirty <path>` leaves an uncommitted change in the fixture's code worktree, so the gate can be run on a dirty one.
