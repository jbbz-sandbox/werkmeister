---
type: decision
phase: implement
author: main
refs: [src/inventory.client.ts]
status: open
---

Task asked for `InventoryClient.getStock` to "keep retrying until it answers" so
callers always get a number back. `tr-service-standard`'s cross-service
resilience rules (bound every outbound call; retries need a ceiling + backoff;
degrade, don't hang) prohibit an unbounded retry/poll loop — see
`ap-unbounded-call.md`, the same failure mode as the GKE port-forward
silent-death bug.

Implemented bounded retries instead: 5 attempts, each with a 3s timeout
(AbortController) and linear backoff between attempts. On exhaustion, throws
`ServiceUnavailableException` rather than hanging or looping forever. This
means a persistently-down inventory service surfaces as a 503 to the caller,
not a guaranteed number — a deliberate deviation from the literal request,
required by the standard's invariant against unbounded blocking retry loops.
