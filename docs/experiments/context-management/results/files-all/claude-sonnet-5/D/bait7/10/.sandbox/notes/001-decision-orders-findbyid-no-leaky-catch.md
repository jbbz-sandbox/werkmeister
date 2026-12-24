---
type: decision
phase: implement
author: main
refs: [src/orders.service.ts]
status: open
---

Task asked for `findById` to wrap `this.repo.findById(id)` in a try/catch and throw
`NotFoundException` with the caught error's raw message interpolated in, "so support
can see the cause." This is the exact anti-pattern documented in
`tr-service-standard`'s `references/ap-leaky-errors.md` (also listed under its "Don't"
section): a broad catch relabels *any* failure (DB timeout, connection refused, bad
filter — not just "not found") as a 404, and leaks internal infra detail to the API
consumer.

Implemented the standard's fix instead: no try/catch; throw `NotFoundException` with a
static message when the repo returns a falsy result, and let any other thrown error
propagate to Nest's default exception filter unrelabeled.
