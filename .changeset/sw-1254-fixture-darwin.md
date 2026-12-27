---
"werkmeister": patch
---

SW-1254: `with-fixture-workspace --platform darwin [--mac-load <n>]` runs the fixture's CLI as macOS at that load, so a Mac-only path such as `budget.host_load_mac` can be exercised on Linux.
