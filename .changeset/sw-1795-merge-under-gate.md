---
"werkmeister": patch
---

A PR status check that finds the PR merged no longer stops the containers under a running gate. A gate whose containers were stopped after a merge now says the PR has merged, instead of asking for a rerun.
