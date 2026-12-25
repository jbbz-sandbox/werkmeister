---
"werkmeister": patch
"werkmeister-core": patch
---

`werkmeister pr rebase` that stops on a conflict now prints the git steps that finish the rebase by hand, as do `pr open`'s base row and `pr watch`'s conflict message. When the base is `main`, each git step matches a workspace allow rule, and none opens an editor, changes a commit's author or message, or moves another branch. Every workspace gets the exact rule `git commit -C REBASE_HEAD`; an interactive one also gets `git add` and the exact `git rebase --no-update-refs origin/main`, `git rebase --continue` and `git rebase --abort` in its own worktrees (`git -C <worktree>`). Interactive workspaces now also deny git's `--output` and `--no-index`, as autonomous ones do: `git diff --output` could write a file that a later allowed git command runs. A git command that only mentions one of them, such as in a commit message, is refused too. An existing workspace gets these rules at its next `werkmeister workspace init`. A failed `regenerate:` and a conflict under `--autosquash` now say what to fix instead of printing a rebase that does not help.
