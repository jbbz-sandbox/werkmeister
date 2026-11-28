---
"werkmeister": patch
---

`with-temp-home --claude-token` logs in only the `claude` on PATH, with the caller's `CLAUDE_CODE_OAUTH_TOKEN`, and keeps the temp HOME for it and everything it starts. A generated `.werkmeister/bin/claude-probe` runs one `claude -p --output-format json` turn and prints its result and `permission_denials`, failing on "Not logged in" or output that is not JSON. The host-script rule says a real-claude probe uses them and never the real HOME, and an autonomous run denies the flag.
