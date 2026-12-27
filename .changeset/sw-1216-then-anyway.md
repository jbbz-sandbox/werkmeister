---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1216: `with-fixture-workspace` takes `--then-anyway <args>`, a step that runs even after an earlier one failed. A run that uses it prints each step's exit code and exits with the last one's. `with-fixture-workspace --help` lists every fixture option.
