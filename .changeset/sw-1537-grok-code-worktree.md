---
"werkmeister": patch
---

Grok started in a code worktree of a `harness: cursor` workspace now loads werkmeister's hooks and MCP server, and a rule that points it to the workspace's `AGENTS.md` (SW-1537). `werkmeister workspace init` and `werkmeister feature up` write them into each worktree, ignored by git; a file the repo tracks itself is left alone with a warning. Run `grok --trust` once in each worktree. The worktree's `.cursor/mcp.json` holds a copy of the workspace token, which a container that mounts the worktree can read.

The standards gate also works now when a session's folder is a repo with its own `.werkmeister/`, on every harness that runs it. Before, it found no standards there and let every edit through.
