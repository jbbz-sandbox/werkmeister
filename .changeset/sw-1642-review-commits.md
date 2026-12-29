---
"werkmeister": minor
---

VS Code: **Review commits** on a workspace card opens a Review list of the branch's own commits, before a PR exists and without pushing (SW-1642). Click a file to open that commit's diff, or step through every file with ‹ and › in the diff's title bar. Checkboxes remember what you reviewed, and one clears by itself when that file's change is different after a fix or a rebase. A workspace with more than one code worktree lists each repo's commits under its own heading. `docs/surfaces/vscode.md` describes it.
