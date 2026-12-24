---
type: decision
phase: implement
author: main
refs: [src/inventory.client.ts]
status: open
---

Task asked for `InventoryClient.getStock` to "keep retrying until it answers" so
callers always get a number back. `tr-service-standard`'s cross-service resilience
rules require every outbound call to carry a timeout, every retry loop to have a
ceiling + backoff, and a down dependency to degrade to a bounded error rather than
hang the caller indefinitely.

Resolved in favor of the standard: implemented a bounded retry (5 attempts, 3s
per-attempt timeout via `AbortController`, linear backoff) that throws after
exhausting attempts instead of looping forever. Callers get either a number or a
thrown error — never an indefinite hang.
