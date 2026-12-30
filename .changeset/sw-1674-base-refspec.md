---
"werkmeister": patch
---

`werkmeister pr gate`, `pr open`, `pr new` and `pr watch` fetch a PR file's `base:` into `origin/<base>` only. A value like `+main:refs/heads/x` could write any branch in the clone that every workspace shares.
