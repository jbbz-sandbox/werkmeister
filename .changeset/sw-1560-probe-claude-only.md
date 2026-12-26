---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1560: `werkmeister workspace init` writes `.werkmeister/bin/claude-probe` only in Claude Code workspaces. In a Codex, Cursor, OpenCode or generic MCP workspace, init and `werkmeister machine migrate` remove an old copy, and the generated rules say no permission probe exists for that harness instead of naming Claude's.
