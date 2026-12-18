---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1488: a feature whose session waits on a person no longer holds its room against a gate's or `feature up --service`'s start until a person frees it. It no longer reads as a run in flight for 30 minutes after its gate ends: only a live gate (its `last-exec` beat in the last 2 minutes) or a pause keeps it, and a `docker exec` running in it keeps it until its question is 5 minutes old (`STARVE_MS`); then the start preempts it as an idle one. A start now fails `NO_CAPACITY` at once ("only a person can free the room") only when the holders that could make room are paused. `Lease` gains `paused`.
