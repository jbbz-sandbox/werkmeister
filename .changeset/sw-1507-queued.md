---
"werkmeister": minor
---

A PR in GitHub's merge queue reads `Queued` instead of `Open` on the workspace cards (dashboard, pane, VS Code), with its place in the phase line: `PR open · queued (#2)` (SW-1507). It no longer asks you to merge it. `werkmeister pr status` prints `open, queued (#2)`, the `workspace-prs` tool `[QUEUED #2]`, and `workspace-prs` and `check-in` carry `queuePosition`. Out of the queue it reads `Open` again.
