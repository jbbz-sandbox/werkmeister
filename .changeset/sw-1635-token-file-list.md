---
"werkmeister": patch
---

`with-fixture-workspace` refuses to read the workspace token in a code worktree too (SW-1635). With `harness: cursor`, `workspace init` writes the token to each worktree's `.cursor/mcp.json`, and a file option took that file when it was named by its path in the workspace, so a run could print the token. The refusal now reads one list in core, `WORKSPACE_TOKEN_FILES`, that the code writing those files uses, and a test fails when init writes the token to a file missing from it.
