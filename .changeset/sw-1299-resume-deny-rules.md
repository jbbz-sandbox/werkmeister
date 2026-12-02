---
"werkmeister-core": patch
---

A headless turn that resumes an auto-mode session now also denies `<workspace>/.werkmeister/bin/with-temp-home --claude-token`. This matches the deny rules an autonomous workspace's settings already carry. Before, the resumed turn got only the base unattended deny list, so it could run a logged-in claude (SW-1299).
