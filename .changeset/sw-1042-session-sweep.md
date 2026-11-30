---
"werkmeister-core": patch
---

SW-1042: `readSessions` no longer deletes a crashed session's file as it reads; `sweepStaleSessions` does, and workspace status runs it. Read-only callers (metrics, the hook path, idle checks) leave session files alone.
