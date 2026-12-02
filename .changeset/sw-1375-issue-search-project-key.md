---
"werkmeister": patch
---

`werkmeister issue search` and `issue ready` take a Jira project key as `--project` (`--project SW`), as `issue create` does, and no longer fail with `no project` on a machine with Jira set up and no `projects:` list in config.yaml. A `projects:` name still works, and a key matches the project that tracks it. Search, ready and create share one project lookup, so they agree (SW-1375).
