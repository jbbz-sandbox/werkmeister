---
"werkmeister": patch
---

`werkmeister workflow export` of a workspace that isn't autonomous keeps each stage's custom self-check (the built-in `propose` stage's "ask the person to approve each PR file"), taken from the workspace's template when the stage's human check is unchanged. Before, the export had no `## Self-check`, so an autonomous run of it fell back to the generic one without a warning. Where the human check was edited, the command now warns instead (SW-1121).
