---
"werkmeister": patch
---

The Claude Code plugin's session-start install check runs only when a session starts in the workspaces root (`paths.workspaces_root`). In any other folder it no longer repairs the CLI or refuses the first typed prompt (SW-1543).
