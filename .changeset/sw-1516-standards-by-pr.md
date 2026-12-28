---
"werkmeister-core": minor
"werkmeister": minor
---

Changes to the standards now go by PR (SW-1516). `werkmeister standards edit` opens a worktree of the standards repo inside the workspace and prints the folder to edit; `werkmeister standards pr --title "<title>"` commits it, opens the PR and removes the worktree. `werkmeister notes graduate`, the graduation prompt in `werkmeister feature down` and the `notes` MCP tool open a draft PR instead of writing into the standards checkout, and the PR becomes ready once its `TODO(graduate)` placeholders are filled in. The note counts as graduated once that PR is merged. A standards folder with no git `origin` is still written in place. An autonomous workspace pre-approves only `standards check` and `standards match`, so `edit` and `pr` ask; there, `--tree` and `--repo` must name a folder inside the workspace. Closing out or removing a workspace refuses while its standards edit is not published. The SDK gains `graduateNoteByPr`; `graduateNote` is unchanged.
