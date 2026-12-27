---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1055: `health_endpoint: mysql` checks a MySQL or MariaDB server by its handshake, as `postgres` and `redis` already do, in the compose healthcheck, the k8s forward probes and the gate's baseline row. It works on `extra_services` sidecars too, and `machine detect` proposes it for `mysql` and `mariadb` images. Outside the compose healthcheck the probe ends with a login for user `w9r` that the server refuses, because hanging up instead can make a server block the host. A sidecar now has 60 seconds to start before failed checks count, up from 5: a cold `mysql:8` needs up to 41.
