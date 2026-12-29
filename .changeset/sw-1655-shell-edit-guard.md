---
"werkmeister": patch
---

The shell edit guard now refuses `cp`, `mv` and redirects through a variable (`C=<worktree>; cat > $C/x`) into a code worktree. It no longer refuses `sed -i` on a file outside it that is named through a variable, a write after `pushd` to another folder, or a `git commit -m $'…'` with an escaped apostrophe.
