---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1581: `werkmeister pr gate` and `pr open` say a test row was killed, probably out of memory, and exit 1 when its first run ends with exit 137 and its automatic retry fails because the container went down with no stop werkmeister recorded. They read `retry later (no capacity)` and exited 75, so people reran a row that needed more memory. Werkmeister now records a `feature stop`, a `feature restart` and the session's auto-stop, as it did its own stops, so a row one of those killed still asks for a rerun. The auto-stop goes through the host daemon, so restart the daemon after upgrading: an older one records nothing. A container stopped outside werkmeister (`docker stop`) after such a kill also reads as killed.
