---
"werkmeister": patch
"werkmeister-core": patch
"werkmeister-mcp": patch
"werkmeister-vscode": patch
---

Experimental ACP relay: `werkmeister internal acp` runs an ACP agent (`claude-agent-acp` by default) for an ACP chat panel such as Zed or Multicoder, passes every message through untouched, and sends each step to the daemon. The daemon pushes it over `GET /api/acp/stream`, and a VS Code workspace card shows it live.
