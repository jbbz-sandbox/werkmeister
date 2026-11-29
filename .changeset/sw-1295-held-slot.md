---
"werkmeister": patch
---

SW-1295: `werkmeister feature up` on a workspace with no `compose.yml` (init found no free slot) writes it for the slot `up` already holds, instead of allocating a second time. When that second allocation timed out (many `up`s at a wave start), `up` went on to start containers with no `compose.yml`, and the context file said the ports were pending while a slot was held.
