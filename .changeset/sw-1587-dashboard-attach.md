---
"werkmeister": patch
"werkmeister-ui": patch
---

When the host isn't macOS, the dashboard now shows the command that attaches to the tmux session a button opened, with a Copy button: Continue in Terminal and New session on a workspace card, Continue in Terminal in the chat panel, and Reconcile with issue on a PR card. Before, nothing said how to reach that session. When the chat panel can't open a session it now gives the reason, on every system; before, it always asked whether the session was reachable (SW-1587).
