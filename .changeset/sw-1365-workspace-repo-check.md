---
"werkmeister-core": patch
"werkmeister": patch
---

`werkmeister machine config --check` now fails when `overrides.workspace_repo` is a repo `gh repo view` cannot see, when `<repos_root>/sandbox-workspace` is not cloned, or when its origin is another repo, each with the command that fixes it; `werkmeister machine setup` reports the same unseen repo (SW-1365).
