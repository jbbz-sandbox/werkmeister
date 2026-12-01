---
"werkmeister-core": patch
---

A PR file's `worktree:` must name one of the workspace's own code worktrees: a plain folder name, directly in the workspace (after symlinks), holding a `.git`. Every `pr` step (gate, open, status, push, autosquash, close-out) leaves a PR file with any other value out, with a warning naming it, before running git; the workspace's other PRs carry on. So a hand-edited `worktree: ../<other workspace>/<repo>` no longer sends `pr status` or close-out's `push origin --delete` to another workspace's clone. Reading state (lifecycle cards, check-in, abandon) still lists such a file (SW-1300).
