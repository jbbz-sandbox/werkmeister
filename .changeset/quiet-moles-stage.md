---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1549: `gitEnv()` drops an inherited `GIT_INDEX_FILE`, so a git call werkmeister makes under a git hook no longer stages into the caller's index.
