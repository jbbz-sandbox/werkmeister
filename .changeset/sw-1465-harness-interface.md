---
"werkmeister-core": patch
---

The agent harness interface is now a documented contract with a conformance suite, and no code outside `harness/` names a harness (SW-1465). In an OpenCode workspace, VS Code's Continue, New Session and Start work now open `opencode` instead of `claude`, and resuming a paused workspace sees an open OpenCode session instead of forking it. A generic `mcp` workspace now gets the same auto-mode check on resume as a Claude Code one (it uses Claude's session readers), so with no recorded auto-mode session "continue" waits for the session instead of going headless. docs-site has an "Adding a harness" page.
