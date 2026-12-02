---
"werkmeister-core": patch
"werkmeister": patch
---

Each test row in `werkmeister pr gate` now counts the test rows that other workspaces' gates are running before it starts. It waits up to 10 min while available memory, less their containers' compose memory limits and its own, would fall under `budget.free_memory`. If memory still doesn't free up, the row doesn't run and the gate exits 75.

A running row holds its limit in `~/.werkmeister/gate-rows/` until it ends. A file left by a killed gate stops counting after 3 min.

Before this, gates that started together each passed the start-time memory check, then ran their rows at the same time until Claude Code killed one for low memory (SW-1351).
