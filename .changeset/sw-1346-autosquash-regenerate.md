---
"werkmeister-core": patch
"werkmeister": patch
---

New `werkmeister pr rebase --autosquash [repo]`: folds each `fixup!` commit onto the merge-base as `pr autosquash` does, and runs the repo's registry `regenerate:` at each commit as `pr rebase` does, so a fixup to a generated file (a snapshot) no longer leaves a stale line-merged copy in each later commit. The pre-approved `pr autosquash` runs no branch code: when its fold changes a `linguist-generated` file and the repo has a `regenerate:`, it refuses, rewrites nothing, and names `pr rebase --autosquash`, which asks before each run (SW-1346).

PR rule 5 names `pr rebase --autosquash` for a rebase over per-ticket commits that each change a generated file, before the hand recipe.
