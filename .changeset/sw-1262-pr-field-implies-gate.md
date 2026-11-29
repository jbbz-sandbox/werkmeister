---
"werkmeister": patch
---

SW-1262: `with-fixture-workspace --pr-field` and `--pr-line` imply `--gate`, the only fixture with a PR file to put them in, so `--pr-field url=https://github.com/o/app/pull/1 pr status` runs instead of exiting 2.
