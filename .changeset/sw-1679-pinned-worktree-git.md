---
"werkmeister": patch
---

`werkmeister pr push`, `pr autosquash`, `pr rebase` and `pr thread` read git config only from the source repo, so a workspace that rewrites its worktree's `.git` file, `commondir` or a submodule's config can't run a command on the host. They refuse a repo with `extensions.worktreeConfig` on.
