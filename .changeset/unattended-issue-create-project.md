---
"werkmeister": patch
---

An autonomous workspace with no `issue_id` can now file follow-ups with `werkmeister issue create`. Before, it refused every project with "files only in its own issue's project (none set)". It now files in the project its `workspace.yml` names (`project:`), or, when it names none, the machine's default project, else its only project. It still refuses any other project and still needs no `--relates`. A workspace with an issue still files only in its issue's project (SW-1443).
