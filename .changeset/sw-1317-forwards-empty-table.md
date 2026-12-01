---
"werkmeister": patch
---

SW-1317: with no `k8s_forward_port` in the registry, the `w9r-k8s-forwards` container now idles (and reports healthy) instead of exiting on its empty forward table and restart-looping, so `werkmeister infra connect` no longer lists `k8s-forwards` as down.
