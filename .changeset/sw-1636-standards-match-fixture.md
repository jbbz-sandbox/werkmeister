---
"werkmeister": patch
---

In a `with-fixture-workspace` run, `werkmeister standards match` refuses a `--tree`, or a `--repo` whose standards folder, that is outside the workspace or holds a symlink, as `standards check --tree` already did.
