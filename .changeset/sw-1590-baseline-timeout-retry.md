---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1590: `werkmeister pr gate` and `pr open` try a service's baseline check once more when it times out, and its row says `retried once after timeout`. One slow answer from a page, on a busy host or after an idle spell, failed the whole gate. A check that times out twice still fails, and any other failure is not retried.
