---
"werkmeister": patch
"werkmeister-core": patch
---

`issue start` no longer writes outside the workspace. Its CLI check reads origin's `main` with `git ls-remote` instead of fetching into the CLI's linked checkout. When origin's `main` is a commit that checkout hasn't fetched, it says "can't tell" with the fix, rather than guessing. Each worktree's sync fetches without `--prune`, so it no longer deletes the remote-tracking refs other workspaces on the same source clone read (SW-1281).
