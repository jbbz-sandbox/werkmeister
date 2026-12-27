---
"werkmeister": patch
---

`werkmeister pr gate`: when a service's container can't start, for example because a secret is missing, its test and baseline rows give that reason. They no longer say "waiting on capacity" because another service's container stopped.
