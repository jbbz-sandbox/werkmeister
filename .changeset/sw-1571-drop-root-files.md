---
"werkmeister": patch
---

Taking a repo out of `repos:` and rerunning `werkmeister workspace init` now removes its worktree on a Linux host when its containers wrote files there as root (node_modules, dist, .turbo). Init stops this workspace's running containers that mount the worktree, a throwaway container gives the files back to you, and then the worktree goes. If that fails, nothing is deleted: the error says why (with the `sudo chown` command to run when files are left), and rerunning init finishes. The rollback of a failed create does the same, and now says when it can't remove a worktree.
