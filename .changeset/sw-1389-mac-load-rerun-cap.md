---
"werkmeister": patch
---

`werkmeister pr gate` now asks for a Mac-load rerun for only one gate run per PR file. After that run, a red test row that ends with the Mac over `budget.host_load_mac` stays red, with `not rerun, this PR file had its Mac-load rerun` and the load note, until a gate of that PR file passes. Before, a real failure could exit 75 run after run while the Mac stayed busy (SW-1389).
