---
"werkmeister": patch
---

`werkmeister issue start` no longer exits 1 with an ENOENT on `node_modules/package.json` when werkmeister was installed from npm: its `CLI:` line now compares the installed version with the latest release.
