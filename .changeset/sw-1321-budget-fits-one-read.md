---
"werkmeister": patch
---

SW-1321: `werkmeister budget fits --wait` checks again before it explains a "doesn't fit", so room that frees between a poll's fit check and its explanation now prints "fits" instead of a second, contradictory "doesn't fit" showing the room free. Another start taking the room within that second check can still leave a stale explanation; the fit decision itself is unaffected. Its test frees the room once the command has said why, instead of after a fixed 1 s sleep, so it no longer fails under load.
