---
"werkmeister": patch
---

When a workspace has the same name as one of its code repos, a record commit and `werkmeister workspace close` now refuse that repo's worktree posing as the workspace's own `.git`. A workspace made before `overrides.workspace_repo` changed still commits and closes out in its old record repo.
