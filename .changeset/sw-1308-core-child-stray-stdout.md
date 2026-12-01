---
"werkmeister": patch
---

The /workspaces pane's core child no longer fails to start when werkmeister-core prints to stdout while it loads (SW-1308). It now skips lines until its `{ ok, sock }` handshake, within the same time limit as before.
