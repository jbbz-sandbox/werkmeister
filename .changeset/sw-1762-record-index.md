---
"werkmeister": patch
---

A submodule added to a workspace's git index while werkmeister commits the workspace's record can no longer run a command on the host. What someone stages in the workspace meanwhile stays staged. Nothing is committed, and the message says why, when another git holds the index lock for over 2 seconds, or when someone commits in the workspace while werkmeister commits everything there. Close-out keeps the workspace when a tracked file changed after it was committed.
