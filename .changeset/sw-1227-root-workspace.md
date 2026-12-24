---
"werkmeister": minor
"werkmeister-core": minor
---

`werkmeister machine setup` and `werkmeister machine migrate` write the workspaces root's `CLAUDE.md`: a generated block between `<!-- >>> werkmeister root >>> -->` markers holding the routing table, on-entry steps, each project's backlog order from `projects:`, the wave rules, "Offering choices" and "The one rule". It is refreshed on every run, and text outside the markers is never changed. A hand-written `CLAUDE.md` with no markers is changed only after a yes to setup's new "Root workspace" question (default no; `--yes`, `--check` and `migrate` never change it). A hand copy in the root's `.claude/skills` of a plugin skill is reported, never removed. New optional `projects.<name>.group_cap` sets the triage group size shown there. The `move-to-jira` skill now ships in the werkmeister plugin and takes its Jira credentials from `werkmeister project env` (SW-1227).
