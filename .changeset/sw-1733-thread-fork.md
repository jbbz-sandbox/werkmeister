---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1733: `werkmeister pr thread` refuses a pull request that comes from a fork, also when the fork's branch has the same name as the workspace's own. `pr hold` already did. Before, it could reply to and resolve a review thread on someone else's pull request.
