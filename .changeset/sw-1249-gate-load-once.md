---
"werkmeister-core": patch
---

A failed `pr gate` row reads the load once and uses it for both its `failed under host load N (over L): rerun` line and its closing `host load a / b / c … on N cores` note. On macOS and Windows that is the Docker VM's load, so the note no longer shows the Mac's near-0 loadavg under a rerun line that says 90 (SW-1249).
