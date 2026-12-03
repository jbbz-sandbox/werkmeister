---
"werkmeister": patch
"werkmeister-core": patch
---

`werkmeister pr push` now pushes a rewrite of the workspace's own PR branch that no conflict flagged: a CI fix folded into its ticket's commit, or a branch `pr rebase` moved onto a newer base. It leases on the PR head it reads itself and refuses unless the branch holds the same PR commits by subject, each kept or modified (none dropped or added), and the branch once held that head, so a session finishes its own auto-fix without a hand force-push. `pr autosquash` now folds a pushed branch too and names `pr push` next (SW-1062).
