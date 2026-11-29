---
"werkmeister-core": patch
---

`pr gate` maps a service a branch renames to its compose id through the service's own `path:` first. A `repo:` block's `path_mappings` entry for the same service (SW-450) comes earlier in the merged registry, and when the machine registry had no entry for that path the rename went undetected and the gate tested from the old container (SW-498).
