---
"werkmeister": patch
---

A failed `werkmeister feature up` points at the log of the container that failed, such as an unhealthy `backend` that `--service frontend` waits on, instead of the requested service's. When a service it starts needs the k8s cluster and the cluster can't be reached, the last line says so and how to fix it.
