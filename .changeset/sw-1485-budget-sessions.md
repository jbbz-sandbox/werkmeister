---
"werkmeister": minor
"werkmeister-core": minor
---

`budget.sessions` in `~/.werkmeister/config.yaml` sets the most sessions this machine runs at once in workspaces labelled `focus` (default 4, `0` for no limit). `/next-wave`'s launcher uses it when `--cap` isn't given, `werkmeister budget status` shows `Sessions: 3 of 4`, and `werkmeister budget fits` exits 75 at the limit (`--sessions <n>` checks against another number). ▶ Start work in the Workspaces pane and in VS Code warns when a start goes over it, and still starts. The SDK gains `sessionsFull`.
