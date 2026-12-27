---
"werkmeister": patch
---

When Docker stops answering, werkmeister says so. A `werkmeister pr gate` row that Docker cut off, or a start that failed while Docker was down, names Docker and its error, and the gate exits 75 (rerun) instead of failing. `werkmeister feature up` adds Docker as the cause, and what to do next, to "docker compose failed (exit N)".
