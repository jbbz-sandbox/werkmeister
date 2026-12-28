---
"werkmeister-core": minor
"werkmeister": minor
---

New command `werkmeister workspace context` prints how full each session's context window got and when it compacted, before close-out and without writing a file; `--json` prints JSON. The `postmortem` skill reads it and proposes a problem row for each session that compacted or passed 80% of its window (SW-1090).
