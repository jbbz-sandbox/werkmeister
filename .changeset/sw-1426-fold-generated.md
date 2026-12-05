---
"werkmeister": patch
"werkmeister-core": patch
---

Grouped-run stage contracts and PR rule 5 now say to fold a fixup that changes a `linguist-generated` file (a man page, the CLI reference, a snapshot) with `werkmeister pr rebase --autosquash <repo>`, which regenerates at each commit, instead of `werkmeister pr autosquash`, which refuses that fold (SW-1426).
