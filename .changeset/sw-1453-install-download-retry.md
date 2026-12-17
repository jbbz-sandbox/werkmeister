---
"werkmeister": patch
---

The werkmeister repo's `werkmeister-install` container retries its docker, docker-compose and kubectl downloads (`curl --retry 3 --retry-all-errors`), so one dropped connection or DNS failure no longer fails `werkmeister feature up`. The docker archive is downloaded to a file before it is extracted: a download cut short used to leave a broken `docker` binary that every later `feature up` kept (SW-1453).
