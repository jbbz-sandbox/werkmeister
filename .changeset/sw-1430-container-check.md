---
"werkmeister": patch
"werkmeister-core": patch
---

The fix, exercise, implement and refactor stage contracts now say to check `docker ps` and start the service's container with `werkmeister feature up --service <name>` before the first container test, in the same words as the propose stage, so a run whose container the idle reaper stopped during a human check doesn't fail its first `docker exec` (SW-1430).
