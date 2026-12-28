---
"werkmeister": minor
"werkmeister-core": minor
"werkmeister-mcp": minor
---

SW-1597: a team can share its projects in one file, `.werkmeister/projects.yaml` in the repo `overrides.standards_dir` points at: tracker, site, key, org, repos, board, `issue_statuses` and `group_cap`. Your own `config.yaml` then needs only your email, and any field you set there wins. `werkmeister project add` offers the shared projects and asks only for what is missing. The shared file is refused, with the key named, when it holds an email, `default` or a secret-looking key. With no `projects.yaml`, nothing changes.
