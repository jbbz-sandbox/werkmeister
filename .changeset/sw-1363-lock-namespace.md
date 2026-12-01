---
"werkmeister-core": patch
---

A lock held on the host is no longer stolen by a werkmeister process in a container that shares `~/.werkmeister` (and the reverse). PIDs are per namespace, so a holder's PID looked dead from the other side. A lock file now records its holder's hostname beside the PID; a lock from another hostname is kept until it is 10 minutes old and only then taken as abandoned. This applies to every `sandboxLock` (slots, caddyfile, scheduler state) and the machine-log rotation (SW-1363).
