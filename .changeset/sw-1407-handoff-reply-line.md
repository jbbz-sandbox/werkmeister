---
"werkmeister-core": patch
---

ICM stage contracts: a hand-off puts each `!` or terminal command on its own line in the reply first, then asks for its result through the question tool; the question may repeat the command but never carries it alone, since a `!` line can't be run from the question dialog (SW-1407).
