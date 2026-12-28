---
"werkmeister": patch
---

When the Claude Code plugin and the CLI are on different versions and the plugin needs something the CLI lacks, the workspaces pane now says so and names both updates to run, instead of showing `core.<name> is not a function` (SW-758). A plugin installed before this release still shows the old error until it is updated.
