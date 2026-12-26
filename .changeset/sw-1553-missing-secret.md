---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1553: `werkmeister pr gate` skips, by name, a service it can't start for a missing secret when the workspace doesn't run it and no changed file maps to it (a root `turbo.json` change reaches every service). Any other failed start still fails the gate.
