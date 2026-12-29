---
"werkmeister": patch
---

In a `with-fixture-workspace` run the fake docker remembers what `compose up`, `docker stop` and `compose down` did, and the fake Docker Engine shows the same containers, so a gate over the budget starts, stops and skips services as a real one does.
