---
"werkmeister": minor
---

VS Code: the commit review now opens inside the workspace's own card, and the separate Review section is gone (SW-1749). A card ends with a **Review commits** line, with how many commits you have reviewed, only when its branch has commits its base lacks. Click the line to open or close the list; it follows new commits by itself within a few seconds. The palette commands Refresh Review and Close Review are gone, since neither is needed any more. ‹, › and ✓ on the diffs work as before, and your ticks are kept. `docs/surfaces/vscode.md` describes it.
