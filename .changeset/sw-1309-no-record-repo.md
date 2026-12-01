---
"werkmeister-core": patch
"werkmeister": patch
---

`workspace new` refuses before making anything when there is no `sandbox-workspace` clone under `repos_root`, naming the fix (`werkmeister machine setup`, or the `git clone`). It used to make a plain folder with only a warning, and that folder's record had no branch. On such a folder, `issue start` and `pr gate` now fail, and `pr open` says "no git repository" instead of "detached HEAD". `workspace close` keeps a folder like that whole in `~/.werkmeister/handoff/<name>/<name>-record.tgz` before deleting it. Before this, its stage outputs were lost (SW-1309).
