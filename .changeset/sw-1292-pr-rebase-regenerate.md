---
"werkmeister-core": patch
"werkmeister": patch
---

New `werkmeister pr rebase [repo]`: rebases the workspace's own clean branch onto its local `origin/<base>`. When the branch changes a `linguist-generated` file, it runs the repo's new registry `regenerate:` command at each rebased commit, in that service's container, and amends the result in. Each commit then keeps a correct snapshot instead of a stale line-merged one. `regenerate:` is read from the machine registry only. It runs only in a container whose `/app` is this worktree. The conflict wake and PR rule 5 point to the command; no mode pre-approves it, since `regenerate:` runs the branch's own build (SW-1292).
