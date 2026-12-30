---
"werkmeister": minor
---

New `werkmeister pr hold [repo] "<what you are fixing>"`: while a session fixes a review comment, its open PR is a draft that says why, out of the merge queue. `werkmeister pr push` marks it ready again, and `werkmeister pr hold --done` does so when there is no such push. Rule 5 and the review wake name it.
