---
"werkmeister-core": patch
"werkmeister": patch
---

`werkmeister pr open` retries the workspace record-branch push once, 10 s later, when it fails the way GitHub's one-off SSH failures do (`Could not read from remote repository`, as the code push already retries, SW-410). When the retry fails too, the line says that close-out (`werkmeister workspace close`) pushes the record branch, so there is nothing to do now. The code PR still opens either way (SW-1377).
