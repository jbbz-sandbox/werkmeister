---
"werkmeister": patch
"werkmeister-core": patch
---

`pr gate` / `pr open` (SW-1435): a row whose container Docker restarted (or something recreated) while it ran, so its `docker exec` ended with `No such exec instance`, now reads `<container> restarted while this row ran: … rerun werkmeister pr open` and the gate exits 75, as for a container stopped under a row (SW-998). It no longer lands as a failure of the change.
