---
"werkmeister": patch
---

`werkmeister standards check` and `standards match` no longer hang on a `--tree` whose symlinks loop, in a `with-fixture-workspace` run or an autonomous workspace, nor does `match` on such a `--repo` in a `with-fixture-workspace` run. The folder is refused at once, like any other that holds a symlink (SW-1741).
