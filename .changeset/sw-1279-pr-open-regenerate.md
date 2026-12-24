---
"werkmeister": patch
"werkmeister-core": patch
---

After its own rebase, `werkmeister pr open` runs the repo's registry `regenerate:` when both sides changed a `linguist-generated` file, instead of failing the base row. With no diff it goes on to the tests; a diff is amended into the commit that last touched the file. It still stops and names the file for a lockfile, in a repo with no `regenerate:`, or when the command fails. `werkmeister pr gate` passes the base row in the cases `pr open` handles (SW-1279).
