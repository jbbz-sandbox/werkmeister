---
"werkmeister": minor
"werkmeister-core": minor
---

A project in config.yaml takes a `repos:` list of checkouts. A workspace created for those repos with no issue ref or `--project` now records that project instead of leaving it to the default; repos mapped to different projects fail the create, naming each repo's project. The wizard and the /workspaces pane's Create tab ask for the project after the repos and fill it in from the mapping (SW-925).
