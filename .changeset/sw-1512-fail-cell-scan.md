---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1512: `werkmeister pr gate` reads PASS and FAIL cells only from table rows. A cell quoted in a bullet, inline code or a code fence no longer fails the gate, or passes it.
