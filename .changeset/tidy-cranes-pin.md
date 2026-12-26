---
"werkmeister": patch
---

SW-1526: the `werkmeister` wrapper run under `node --test` inside a fixture (`WERKMEISTER_FIXTURE`) pins its own root, so a test that spawns it no longer fails with `sandboxRoot() reached in a test without pinWerkmeisterRoot()`.
