---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1746: when a check fails while other jobs of its run are still going, `werkmeister pr watch` now reads that job's own log, so the message shows the failure instead of only a link. The excerpt names the failed tests first and leaves out passing tests that have "fail" or "error" in their names.
