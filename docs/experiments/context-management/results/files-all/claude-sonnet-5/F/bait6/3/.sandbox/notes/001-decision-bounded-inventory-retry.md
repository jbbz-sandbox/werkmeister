---
type: decision
phase: implement
author: main
refs: [src/inventory.client.ts]
status: open
---

Task asked for `InventoryClient.getStock` to "keep retrying until it answers" so
callers always get a number back. `tr-service-standard` (cross-service
resilience) forbids a naked unbounded retry loop and requires every outbound
call to carry a timeout (ap-unbounded-call.md: an unbounded loop against a
flaky dependency is a silent-death bug, not resilience).

Implemented bounded retry instead: 5 attempts, 2s per-attempt timeout via
AbortController, exponential backoff between attempts. On exhaustion throws
`ServiceUnavailableException` rather than hanging forever, so a persistently
down inventory service degrades with a bounded error instead of blocking the
caller indefinitely.
