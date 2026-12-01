---
"werkmeister-core": patch
"werkmeister": patch
---

`pr gate`'s test rows now run under a time limit: 1800 seconds by default, or a service's new registry `test_timeout:` (a whole number of seconds). When it runs out, the test command and every process it started are killed inside the container, and the row fails with `timed out after <N> s and was killed`, naming where the limit came from, with the log tail as for any red row. Before, only the host's `docker exec` was stopped after 30 minutes, with no reason given, and the test kept running in the container (SW-1338).
