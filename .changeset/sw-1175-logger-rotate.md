---
"werkmeister-core": patch
---

SW-1175: the machine log checks its 10 MB cap every 1000 writes, not only at a process's first write, so a long-running daemon rotates it too. A process that finds the log already rotated by another one leaves the new file alone, and a rotation that loses that race no longer fails the write.
