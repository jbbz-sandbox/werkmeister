---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1610: `pr open` reuses a passing `pr gate --tests` run on uncommitted files once those same files are committed. The recorded pass is now keyed on the content the gate tested, not on the commit. A changed file, a moved base or a changed test command still reruns the tests, and a gate whose files change while it runs records nothing. The first `pr open` after upgrading runs the tests once more, since older records don't hold the content.
