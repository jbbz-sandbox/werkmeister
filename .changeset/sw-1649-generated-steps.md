---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1649: the rebase steps the gate's base row and `pr rebase` print now say what to do with a generated file, as `pr watch`'s conflict message did. All three also say that a file marked `merge=union` is never named as a conflict, and how to check it at each stop.
