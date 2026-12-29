---
"werkmeister": patch
---

`werkmeister machine stats` and `machine optimize` print a recommended memory limit of 1536M or 2560M as it is, instead of as `1G` or `2G`, which could sit just above the observed peak.
