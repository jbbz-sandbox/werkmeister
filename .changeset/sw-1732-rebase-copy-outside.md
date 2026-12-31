---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1732: `werkmeister pr rebase` now regenerates files in a private folder under `~/.werkmeister` instead of one inside the workspace. At each commit it checks that this folder has not become a link to another folder, before the build and again before the commit. If it has, the rebase stops, the branch stays as it was, and the message names the link. Before, a link planted during one commit's build could send the next build, or the commit, into another repo.
