---
"werkmeister-core": patch
---

SW-1480: a `pr watch` headless wake of a person's workspace (no `autonomous: true`) no longer pre-approves `issue create --relates <issue>`; the rule now exists only where `unattendedCreateRefusal` checks it.
