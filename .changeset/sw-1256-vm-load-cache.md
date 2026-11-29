---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1256: `budget status` and the pane's `budget` tool now read the Docker VM's load at most once every 5 minutes (was 1), so an open pane no longer starts a `docker run alpine` probe every minute on the machine whose load it reports. Admission and `with-temp-home` read the load as before.
