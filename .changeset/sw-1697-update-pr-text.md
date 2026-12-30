---
"werkmeister": patch
---

The PR rules now say how to update an open PR's text from its PR file: `gh api -X PATCH`, then read it back. `gh pr edit` stops on GitHub's Projects (classic) error and changes nothing.
