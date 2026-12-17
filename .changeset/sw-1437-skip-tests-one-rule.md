---
"werkmeister": patch
"werkmeister-core": patch
---

`pr gate` / `pr open` (SW-1437): an approved `skip_tests.<svc>` now skips that service's test row and its baseline row whether its container is up or down. Before, a running container ran the skipped tests anyway, and a stopped one failed the baseline row, so a local `web`/`api` service could not get through either way. A branch-rewritten `test:` is still refused (SW-627).
