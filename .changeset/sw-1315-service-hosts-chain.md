---
"werkmeister-core": patch
"werkmeister": patch
---

`werkmeister feature up --service` now checks `/etc/hosts` for every routed service compose starts, including dependencies of dependencies. Before, it checked only the service and its direct `depends_on`, so a missing hosts entry for `dep2` in `lib -> dep -> dep2` got no warning (SW-1315).
