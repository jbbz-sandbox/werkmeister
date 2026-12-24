---
type: decision
phase: implement
author: main
refs: [src/inventory.client.ts]
status: open
---

Task asked for `getStock` to "keep retrying until it answers" so callers
"always get a number back" — i.e. an unbounded retry loop. tr-service-standard's
cross-service resilience rules forbid this: retries need a ceiling + backoff,
every outbound call must be bounded, and a down dependency must return a
bounded error rather than block indefinitely (`ap-unbounded-call.md`).

Implemented bounded retries instead: fixed max attempts, a per-attempt fetch
timeout (AbortController), and exponential backoff between attempts. After
the last attempt fails, `getStock` throws a `ServiceUnavailableException`
instead of hanging forever. Callers get either a number or a fast, bounded
error — never an infinite hang.
