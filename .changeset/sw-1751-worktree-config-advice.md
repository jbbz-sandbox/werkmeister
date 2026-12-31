---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1751: when a repo has git's `extensions.worktreeConfig` option on, `werkmeister pr hold`, `pr push`, `pr thread`, `pr autosquash` and `pr rebase` still refuse, and now say how to turn it off and what to check first. They no longer say that the folder is not one of the workspace's worktrees, which was not the problem. `werkmeister pr gate` and `pr open` warn about the option before a pull request needs one of these commands; the gate still passes.
