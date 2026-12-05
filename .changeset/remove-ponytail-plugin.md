---
"werkmeister": patch
---

Workspaces carry the ponytail skills themselves (`w9r-ponytail` and `w9r-ponytail-review`), so a machine that still has the ponytail Claude Code plugin loads the same coding rules twice: once from the plugin when a session starts, and again when the workspace's `w9r-ponytail` skill is invoked. You can remove the plugin with `claude plugin uninstall ponytail@ponytail`. First run `werkmeister skills sync` in any workspace created before the skills were added. `werkmeister machine setup` does not remove the plugin for you.
