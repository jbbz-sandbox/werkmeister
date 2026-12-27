---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1280: `with-fixture-workspace` takes `--workspace-field <key>=<value>` (repeatable), which sets one field of the fixture's workspace.yml, such as `issue_id=SW-595` or `autonomous=true`, without a file. It takes the same keys as `--workspace <file>` and wins over that file. `--workspace`, `--config` and `--running` now also accept a file under the workspace's own `stages/`, so evidence files no longer have to be copied into a code worktree. `issue start` in a fixture run no longer asks the real GitHub or npm whether the CLI is current.
