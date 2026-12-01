---
"werkmeister-core": patch
---

The PR gate's stages check looks only at stage folders: a Finder `stages/.DS_Store` (or any other file or dot-entry under `stages/`) no longer fails it as `no output yet: .DS_Store` (SW-1347).
