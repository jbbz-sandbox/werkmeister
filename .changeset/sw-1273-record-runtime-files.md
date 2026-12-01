---
"werkmeister-core": patch
---

A workspace's `.gitignore` now ignores `.werkmeister/pr-status.lock` and `.werkmeister/.gate/`, so a `pr status` or a jit standards-gate session no longer leaves the record branch dirty. An existing workspace picks the lines up on its next `feature up`. The `gate-runs-*` retry counters stay on the record: `pr open` commits them with the gate logs (SW-1273).
