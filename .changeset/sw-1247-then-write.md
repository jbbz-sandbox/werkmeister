---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1247: `with-fixture-workspace --then-write <path> <text>` is a step that creates (or replaces) a stage output, `stages/<stage>/output/<name>.md` (never a `pr-*` PR file), in a folder that already exists, such as `stages/<first>/output/decisions.md`, so a gate exercise can seed the follow-ups check. `--then-append` still refuses a missing file.
