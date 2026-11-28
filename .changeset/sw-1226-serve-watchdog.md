---
"werkmeister": patch
---

SW-1226: a `werkmeister workspace serve --dashboard` killed with SIGKILL (a task stop) no longer leaves its Docker network, containers or seeded HOME behind: a detached watchdog removes them within a few seconds of the serve process going away.
