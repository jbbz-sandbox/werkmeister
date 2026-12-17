---
---

SW-1434: tests only. vitest 3.2.7 is patched (`patches/vitest@3.2.7.patch`) so its worker RPC timeout is 10 min, not 60 s, and the MCP tests wait on the server's listening line (`waitForListening`) instead of a fixed count of polls. No package changes behaviour.
