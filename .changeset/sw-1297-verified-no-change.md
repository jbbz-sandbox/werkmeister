---
"werkmeister-core": patch
---

A grouped PR's member that was verified with no code change now ships no commit, since Rebase and merge drops an empty one. The ICM spec and propose contracts say to list it on a `verified, no change:` line in the PR body. The gate's group row accepts a member listed there and warns on any empty commit on the branch (SW-1297).
