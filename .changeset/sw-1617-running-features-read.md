---
"werkmeister-core": patch
"werkmeister": patch
---

`werkmeister budget status` no longer says "docker unavailable" while Docker works, and a start no longer skips its budget check then (SW-1617). Two causes. The read asked the docker CLI for `NanoCpus`, a name it doesn't know (its own is `NanoCPUs`), so it fell back to the engine's raw reply, and on an engine that leaves out `MemoryReservation` (kiri) every read failed while a feature ran. And a container removed between `docker ps` and `docker inspect` threw away the features still running. Any other failed read still counts as unreadable. On such an engine the budget check, preemption and the idle reaper now see what runs, so a start can wait for room and an idle feature is stopped.
