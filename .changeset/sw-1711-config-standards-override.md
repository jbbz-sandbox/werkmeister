---
"werkmeister": patch
---

`werkmeister workspace init --config <file>` saves a `standards_override` set in that file (or in the one `WERKMEISTER_WORKSPACE_CONFIG` names) to `workspace.yml`. It was ignored before: the standards table, the standards gate and `skills check` all missed it.
