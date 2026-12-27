---
"werkmeister": patch
"werkmeister-core": patch
---

On Linux, `/next-wave`, `claude-resume`, `pr-reconcile` and the pane's Logs button open their session in a detached tmux session and say how to attach to it; before, they called macOS's `open` or `osascript` and failed. Without tmux they say to install it. `resumeClaudeInTerminal`, `launchPrReconcile` and `followLogsInTerminal` return that command as `attach`. On every system, `/next-wave` now reports a session still waiting at Claude Code's trust prompt as `needs a person`, not `started` (SW-1580).
