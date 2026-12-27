---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1241: every `with-fixture-workspace` file option takes a file anywhere in the workspace, such as `.werkmeister/fixture/` or a stage's `output/`, except an `.env*`, a `.git` and the workspace token.
