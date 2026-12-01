---
"werkmeister-core": patch
---

`workspace init` now reads every service through the branch's own `.werkmeister/services.yaml`, not only for its repo ownership check. A service a branch adds gets its restart line, its stage text, its standards, its `.mcp.json` archetype and its jit agents and skills before the branch merges, including when `workspace.yml` lists no `services:`. The allow rules still take service commands from the machine registry only (SW-845/854), so a branch can't pre-approve its own `test:`. `services.local.yaml` is always read from the werkmeister home (`~/.werkmeister`), as the docs say, even when `services_yaml` or `WERKMEISTER_SERVICES_YAML` moves `services.yaml`. A copy left beside a moved `services.yaml` is named once, with where to move it (SW-1272).
