---
"werkmeister": patch
---

`werkmeister workspace init --prune-context`, `workspace close`, `workspace abandon` and the run metrics no longer run git on a `.git` that is not the workspace's own. An agent or a container could replace it with one whose config runs a command on your machine, or that made `--prune-context` delete a file git can't restore. Close-out now refuses a code folder that is a standalone clone, has a replaced `.git`, or is on another workspace's branch: push what you need from it by hand, move or delete the folder, and close the workspace again.
