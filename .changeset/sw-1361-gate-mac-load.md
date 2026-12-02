---
"werkmeister-core": patch
"werkmeister": patch
---

On macOS, `werkmeister pr gate`'s test rows now wait for the Mac's own load. Before each test row, the gate waits up to 10 min while the Mac's 1-minute load is over `budget.host_load_mac`. If it's still over after that, the row doesn't run and the gate exits 75.

The row's container was admitted before the Mac got busy, and the Docker VM's load inside it stayed around 4 while the Mac sat near 150, so timing tests failed.

A red test row that ends with the Mac over that limit now ends with `failed under Mac load N (over L, budget.host_load_mac): rerun`, and the gate exits 75 whatever failed.

A failed row's load line now gives the Mac's load and the Docker VM's side by side, each labelled. When the VM can't be read, it says so instead of showing the Mac's load as the VM's. A failed `with-temp-home` run inside a container now says `Docker VM load` (SW-1361).
