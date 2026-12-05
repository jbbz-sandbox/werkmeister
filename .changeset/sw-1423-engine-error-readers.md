---
"werkmeister-core": patch
"werkmeister": patch
---

When the Docker engine client fails to load or the daemon can't be reached, the MCP `status` tool now returns a tool error, `Can't reach the Docker engine: <cause>`, instead of a normal result with every workspace and the infra `unknown` (the error still carries the workspace rows, so the dashboard keeps who needs you); `werkmeister feature down --all-features` fails with the same message and exits 1 instead of printing "No active features to stop."; the `/workspaces` pane's infra chip and the dashboard name the cause. `getWorkspaceStatuses()` returns it as a new `engineError` field (null when Docker answered), and `werkmeister-core/docker` exports `readProjectContainers()`, which keeps the cause that `projectContainers()` drops (SW-1423).
