---
"werkmeister-core": patch
"werkmeister": patch
---

`werkmeister workspace close` and `abandon` now delete the workspace's `refs/werkmeister/wip/<workspace>/` snapshots that `pr gate` and `pr open` save in each source repo, in the same step that deletes its local branch, so `git gc` can reclaim their objects. Another workspace's snapshots stay, including one whose name starts with this workspace's (SW-1383).
