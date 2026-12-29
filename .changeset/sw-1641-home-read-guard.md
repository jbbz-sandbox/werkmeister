---
"werkmeister": patch
---

A workspace session can no longer read your own `~/.werkmeister` directly. The hook refuses it and names what to use instead: the repo's `.werkmeister/services.yaml`, `werkmeister project list`, `werkmeister machine config`, or asking you. The first stage's contract says the same in one sentence.
