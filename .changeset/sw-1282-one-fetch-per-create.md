---
"werkmeister-core": patch
---

`workspace new` fetches each code repo once per create, down from three times (create's preflight, init's preflight, worktree creation). That fetch, and the `remote set-head` behind an unset `origin/HEAD`, now time out after 300 s, and a credential prompt fails at once: either fails the create before anything is made, naming the repo. The fetch no longer prunes the shared clone's remote-tracking refs, which other workspaces read, and runs no auto gc. A plain `workspace init` that adds a repo also fetches it once (SW-1282).
