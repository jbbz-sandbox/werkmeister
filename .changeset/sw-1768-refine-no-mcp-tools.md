---
"werkmeister-core": patch
---

Text in an issue can no longer make Claude call your own MCP tools while it refines an issue, fills in an issue form or fills in a new workspace from its issue: those calls now load no settings, plugins or MCP servers. A login or provider set in `~/.claude/settings.json` (`env`, `apiKeyHelper`) is therefore no longer used there.
