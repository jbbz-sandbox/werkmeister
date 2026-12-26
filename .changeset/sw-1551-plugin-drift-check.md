---
"werkmeister": patch
---

From a repo checkout, `werkmeister machine setup` and `werkmeister workspace init` warn again when the installed Claude Code plugin is stale or missing: they looked for the checkout's plugin in a folder that does not exist. A plugin loaded through `CLAUDE_CODE_PLUGIN_DIRS` is not reported as missing (SW-1551).
