---
"werkmeister": patch
---

`with-fixture-workspace --gate` now runs `workspace init --no-build` itself before the first step, unless that step is already `workspace init`. Before, a bare `--gate pr gate --tests` always failed with a `start lib: No compose.yml found` row: the gate re-runs the kept `demo-lib` container's setup one-shot from compose.yml, and only init writes that file. A failing `lib` test still fails the gate (SW-1367).
