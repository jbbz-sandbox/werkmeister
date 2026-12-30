---
"werkmeister": minor
"werkmeister-core": minor
---

SW-1683: close-out records which coding standards each Claude Code session loaded. The metrics event log gets one `standard.load` per session and active standard: loaded before the first edit it governs, after it or never, and how many edits came after a compaction with no new load. The `metrics` report's new `standards` field counts them per standard and per context strategy (`icm`, `jit`). Workspaces closed before this version are not backfilled. The SDK gains `StandardLoadCounts`.
