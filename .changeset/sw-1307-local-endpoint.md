---
"werkmeister-core": patch
---

The ICM bugfix reproduce (step 5) and fix contracts now say: when the change opens a socket, port, pipe or other local endpoint, the decision lists who can reach it (file mode or bind address, and whether a shared tmp, a container or another user can), the calls it serves as an allowlist, and how a caller authenticates or why it doesn't need to (SW-1307).
