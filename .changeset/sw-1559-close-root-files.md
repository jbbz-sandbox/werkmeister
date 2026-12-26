---
"werkmeister": patch
---

`werkmeister workspace close` and `workspace abandon` no longer stop halfway with an EACCES on a Linux host. Files the workspace's containers wrote as root (node_modules, dist, .turbo) are given back to you, by a throwaway container that sees only the workspace folder, before anything is deleted. If that fails, nothing is deleted: the error names the `sudo chown` command to run, and closing again finishes.
