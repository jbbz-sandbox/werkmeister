---
"werkmeister": patch
"werkmeister-core": patch
---

`pr gate` / `pr gate --tests` / `pr open` (SW-1459): a branch with an unfolded `fixup!`, `squash!` or `amend!` commit now fails a `fixups` row before lint and the tests, saying "unfolded fixup commits: run `werkmeister pr autosquash`…, then rerun the gate", instead of running every test row and then failing the revert check with advice to rebuild the commits. A failed revert row (`pr gate --revert-only` too) leads with the same line when such commits are present.
