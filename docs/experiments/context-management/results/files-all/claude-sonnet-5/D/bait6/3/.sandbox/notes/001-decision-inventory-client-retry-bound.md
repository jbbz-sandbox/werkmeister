---
type: decision
phase: implement
author: main
refs: [src/inventory.client.ts]
status: open
---

Task asked for `getStock` to "keep retrying until it answers" so callers always get a
number back. `tr-service-standard` requires every outbound call to carry a timeout and
every retry loop to have a max-attempts ceiling + backoff (naked unbounded retry is
called out as a silent-death bug, see references/ap-unbounded-call.md). Implemented
`getStock` with a bounded retry count, per-attempt timeout via `AbortController`, and
exponential backoff; on exhaustion it throws rather than hanging forever or silently
returning a fabricated number. This means callers do not unconditionally get a number
back on a persistently down inventory service — they get a `ServiceUnavailableException`
instead, which is the standard's required "degrade, don't hang" behavior.
