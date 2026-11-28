---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1244: `werkmeister machine migrate` now commits what it regenerates in each workspace (`.werkmeister/bin/with-temp-home`, `with-fixture-workspace`, `.claude/settings.json` and its permission record) on the record branch as `chore: regenerate workspace scripts`, and a `workspace init` rerun commits the two scripts with the contracts. A running workspace's record branch no longer shows generated files its session didn't write.
