---
"werkmeister": patch
---

`werkmeister pr rebase --autosquash` now folds `fixup!` and `squash!` commits and runs the repo's `regenerate:` at each commit. Before, the CLI dropped `--autosquash` before it reached the rebase, so it ran a plain rebase and printed `nothing to rebase` whenever HEAD already held `origin/<base>` (SW-1384).
