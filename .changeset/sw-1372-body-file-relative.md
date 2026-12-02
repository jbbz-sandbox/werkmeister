---
"werkmeister": patch
---

`werkmeister issue create --body-file <relative path>` reads the path from the current folder, and when it is not there, from the workspace root, so an autonomous workspace's agent whose shell sits in a code worktree can still pass `stages/…/<file>.md`. The path must still resolve inside the workspace. A missing file is now refused with the path it looked at (SW-1372).
