---
"werkmeister": patch
"werkmeister-core": patch
---

next-wave's launcher no longer counts a session toward `--cap` once every PR its workspace needs is open (not a draft) or merged (SW-1651). A finished session that only waits for review used to keep its slot until the merge, so queued workspaces didn't start. A workspace with a draft PR, a PR closed without merging or being replaced, or a PR still to open (an unpublished standards edit, or, while another PR is open, a repo with no PR file) keeps its slot; `werkmeister pr adopt --no-pr` says a repo needs no PR, and the `waiting:` line says how many sessions it leaves out, open and merged. `werkmeister pr adopt` of a GitHub draft, and `werkmeister pr open` on a branch that already has one, now write a `hold:` in the PR file, so that draft keeps its slot too; empty it once the PR is ready.
