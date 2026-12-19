---
"werkmeister-vscode": patch
"werkmeister-core": patch
---

SW-1499: the VS Code Workspaces view shows "Could not find the werkmeister CLI" only when the CLI really cannot be found (the new `CliNotFoundError`, thrown by `resolveSandboxBin()` and `sandboxRoot()`). A Docker failure now reads "Docker not responding", and any other refresh error reads "werkmeister refresh failed: `<first line>`".
