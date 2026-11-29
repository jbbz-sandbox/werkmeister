---
"werkmeister": patch
---

SW-1302: `werkmeister feature up --service <name>`, and a queued service start when it is granted, warn about `/etc/hosts` only for the routed hostnames of that service and the services compose starts with it, not every route in the registry. `feature up`, `feature down` and `infra proxy-reload` still check every routed hostname.
