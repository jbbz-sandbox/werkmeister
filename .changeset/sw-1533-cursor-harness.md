---
"werkmeister": minor
"werkmeister-core": minor
"werkmeister-mcp": patch
---

New `harness: cursor` for Cursor / Grok Build: `workspace init --harness cursor` writes `.cursor/mcp.json` (the daemon and this workspace's token, git-ignored) and `.cursor/hooks.json` (session-start context, standards gate, PR guard, agent state, auto-stop), and Continue opens `grok`. Trust the folder once with `grok --trust`. The session transcript tools don't read Grok sessions yet (SW-1533).
