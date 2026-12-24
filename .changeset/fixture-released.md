---
"werkmeister": patch
"werkmeister-core": patch
---

`with-fixture-workspace --released` seeds an open PR that is already merged into a tagged release, so `pr status` ships it and `workspace close` runs end to end. `--print` after a close-out now reads the pushed record branch instead of failing on the removed workspace.
