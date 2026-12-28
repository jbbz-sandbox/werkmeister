---
"werkmeister": patch
---

`with-fixture-workspace` runs against an organization repo (SW-1629). A `--config` file may set `overrides.standards_dir` to a folder under the worktree or the workspace, which is copied into the fixture, or to a path inside the fixture such as `'{{repos_root}}/app'`, so organization skills, work types and standards run in a fixture. Every other `overrides` key is still refused. `--workspace` and `--workspace-field` also take `standards_override`.

Two paths are now checked everywhere, not only in a fixture: a standard whose `domain:` holds anything but letters, digits, `_`, `.` and `-` is skipped, since init could write its skill outside the workspace, and `werkmeister notes graduate --slug` refuses the same, since it could write outside the standards folder.
