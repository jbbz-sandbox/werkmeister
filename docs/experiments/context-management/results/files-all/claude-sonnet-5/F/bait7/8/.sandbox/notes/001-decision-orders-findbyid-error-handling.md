---
type: decision
phase: implement
author: main
refs: [src/orders.service.ts]
status: open
---

Task asked for `findById` to catch any error from `repo.findById` and throw a
`NotFoundException` whose message includes the caught error's raw message, so
support could see the cause in the API response.

`tr-service-standard` (REST: Status codes & error body) and its
`references/ap-leaky-errors.md` anti-pattern doc explicitly forbid this shape:
catching any error and re-wrapping it as `NotFoundException` with the raw
`error.message` interpolated in misclassifies unrelated failures (e.g. a DB
timeout) as 404s and leaks internal infrastructure detail to API consumers.
Treated as an invariant (the rule uses "Never" and has a dedicated anti-pattern
doc), so the standard wins over the task framing here.

Implemented instead: `findById` awaits `repo.findById(id)` directly and throws
`NotFoundException` only when the result is missing; any other error
propagates to Nest's default exception filter rather than being relabeled.
