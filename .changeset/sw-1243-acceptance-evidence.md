---
"werkmeister-core": patch
"werkmeister": patch
---

The bugfix workflow's `repro.md` now carries an `## Acceptance evidence` list: for each acceptance criterion, the test kind, command and file it asks for. The fix stage, which doesn't read `BRIEF.md`, produces each item, and the exercise stage reads the list (SW-1243).
