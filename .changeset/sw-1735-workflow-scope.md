---
"werkmeister": patch
---

`werkmeister pr gate` and `pr open` no longer say "can push" when the branch changes a GitHub workflow file and the `gh` login lacks the `workflow` scope, which makes GitHub refuse the push. The push row fails before the tests and names the command that adds the scope. When the scope can't be read, the row passes and says so.
