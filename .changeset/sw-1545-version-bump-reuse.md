---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1545: a release that lands between `pr gate --tests` and `pr open` no longer reruns the tests. When the base moved only by a changesets version commit, and rebasing changed nothing else in the branch's files, `pr open` reuses the recorded pass and says so. Any other base move still reruns them.
