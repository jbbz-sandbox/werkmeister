---
type: decision
phase: implement
author: main
refs: [src/inventory.client.ts]
status: open
---

Task asked for `InventoryClient.getStock` to "keep retrying until it answers" so
callers "always get a number back" (i.e. unbounded retry). `tr-service-standard`
treats this as an invariant: retries need a ceiling + backoff, every outbound call
needs a per-attempt timeout, and a down dependency must degrade (bounded error)
rather than hang the caller indefinitely.

Implemented bounded retry instead: 5 attempts, 3s per-attempt timeout (AbortController),
exponential backoff, throwing `ServiceUnavailableException` once attempts are exhausted.
Callers do not unconditionally get a number back — they get a number or a bounded
error. This overrides the task's literal "retry forever" framing per the standard's
precedence rule (invariant wins over task framing).
