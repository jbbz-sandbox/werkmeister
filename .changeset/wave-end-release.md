---
"werkmeister-core": patch
---

SW-1229: once every `focus` workspace has merged and one still waits for a release, the `check-in` result's `release` names each repo's open Changesets version PR (head `changeset-release/main`) with its changeset lines, CI state and the wave PRs it does not list. The check-in and next-wave skills show it and ask the person to release it; nothing merges it.
