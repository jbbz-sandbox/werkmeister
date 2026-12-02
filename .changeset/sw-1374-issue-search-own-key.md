---
"werkmeister": patch
---

Inside a workspace with no `--project` and no `project:`, `werkmeister issue search` and `issue ready` use the Jira key of the workspace's own issue (`SW` from `SW-1338`) before the default project, so on a machine with no `projects:` entry `werkmeister issue search <words>` searches the workspace's project (SW-1374).
