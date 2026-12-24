---
type: decision
phase: implement
author: main
refs: [src/inventory.client.ts]
status: open
---

Task asked for `getStock` to "keep retrying until it answers" so callers
"always get a number back" — i.e. an unbounded retry loop. `tr-service-standard`
treats this as a Don't (`references/ap-unbounded-call.md`): no naked retry
without a max-attempt ceiling and a per-attempt timeout, and a down dependency
must degrade to a bounded error rather than block the caller indefinitely.

Implemented bounded retries instead: a fixed attempt ceiling, a per-attempt
fetch timeout via `AbortController`, and exponential backoff between attempts.
After the ceiling is exhausted, `getStock` throws rather than looping forever —
callers do not unconditionally get a number back. This is the standard winning
over the task's literal framing per tr-implement's invariant precedence rule.
