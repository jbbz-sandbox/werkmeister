---
"werkmeister-core": patch
"werkmeister": patch
---

`werkmeister feature status` (and `infra status`) now prints `Can't reach the Docker engine: <cause>` and exits 1 when the Docker engine client fails to load, the socket is missing, or the daemon doesn't answer within 10 s. Before, it exited 0 and showed an empty state: infra "not running", "No active features" and the caches "not created". werkmeister-core exports the check as `assertEngine()` from `werkmeister-core/docker` (SW-1419).
