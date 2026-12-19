---
"werkmeister-core": patch
---

The 04_propose Human check now says to ask each PR file's approval through the question tool in the turn the file is written, even while `werkmeister pr gate --tests` still runs. The plugin's stop guard blocks a turn that ends with a `pr-*.md` at `status: draft`, naming the file, also while a gate runs (SW-1240).
