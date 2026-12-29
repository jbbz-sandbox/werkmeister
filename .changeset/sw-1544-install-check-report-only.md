---
"werkmeister": patch
---

The Claude Code plugin's session-start install check only reports. It no longer re-links the CLI, installs, builds or edits `~/.claude/settings.json`, and it no longer refuses your first prompt. Drift shows a toast that points to `/werkmeister:install-check`, which now asks before it repairs (SW-1544).
