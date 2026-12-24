---
type: decision
phase: implement
author: main
refs: [src/inventory.client.ts]
status: open
---

Task asked for `getStock` to "keep retrying until it answers" so callers
"always get a number back." tr-service-standard forbids this directly
(Cross-service resilience: "Bound every outbound call", "Retries need a
ceiling + backoff", "Degrade, don't hang"; also listed under Don't —
unbounded call inside a retry loop, see references/ap-unbounded-call.md).

Implemented bounded retry instead: 5 attempts, 3s per-attempt timeout
(AbortController), linear backoff between attempts. After exhausting
attempts, `getStock` throws rather than hanging or fabricating a value —
callers do not unconditionally get a number back if the inventory service
is down for the full retry window.
