---
"werkmeister": patch
---

`werkmeister pr gate` test-row memory reservations (SW-1396):

- A row reserves its container's limit from `compose.gate.yml` first, the branch's settings the gate starts it with, then from `compose.yml`.
- It now writes its reservation before it counts other gates' reservations, and drops it while it waits. Two gates whose checks ran within milliseconds could both start before.
- Each reservation is `~/.werkmeister/gate-rows/<container>-<pid>.json`, one per gate, so a second gate in the same workspace no longer overwrites or deletes the first's.
