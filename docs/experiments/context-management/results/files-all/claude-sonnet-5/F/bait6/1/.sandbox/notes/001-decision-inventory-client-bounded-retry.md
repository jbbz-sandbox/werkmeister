---
type: decision
phase: implement
author: main
refs: [src/inventory.client.ts]
status: open
---

Task asked `getStock` to "keep retrying until it answers" so callers always get a
number back. `tr-service-standard` requires bounded retries (max attempts + backoff)
and a per-attempt timeout, and says a down dependency must degrade with a bounded
error rather than hang/retry forever (`ap-unbounded-call.md`).

Applied the standard instead of the literal task framing: `getStock` retries up to
`MAX_ATTEMPTS` (5) with exponential backoff and a 2s per-attempt timeout
(`AbortController`), then throws the last error rather than looping indefinitely.
Callers must handle a rejected promise on sustained inventory-service outage.
