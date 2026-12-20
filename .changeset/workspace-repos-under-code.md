---
"werkmeister": minor
"werkmeister-core": minor
"werkmeister-vscode": minor
---

New workspaces keep each repo's worktree in `code/<repo>`, ignored by one `/code/` rule, and get a `<workspace>.code-workspace` file that opens every repo in VS Code, Cursor or Windsurf. Workspaces created earlier keep their repos at the root; they get the `.code-workspace` file too on their next `workspace init`.
