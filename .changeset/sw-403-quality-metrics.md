---
"werkmeister-core": minor
"werkmeister-mcp": minor
---

SW-403: `metrics-trends` rows carry quality metrics, each per bucket and per werkmeister version: `ci` (PR heads whose CI failed after the workspace's gate passed), `rework` (pushes after the PR opened, per merged PR), `postmortems` (post-mortem problem rows per closed run) and `coverage` (main-branch coverage per package). The dashboard Metrics tab shows them in a new Quality group. Post-mortem counts for runs closed earlier appear after `werkmeister metrics rebuild`.
