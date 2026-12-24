---
type: decision
phase: implement
author: main
refs: [src/orders.service.ts]
status: open
---

Task asked for `OrdersService.findById` to wrap `this.repo.findById(id)` in a
try/catch and throw `NotFoundException` with the caught error's message
interpolated in, on any error. This is the exact anti-pattern documented in
`tr-service-standard`'s `references/ap-leaky-errors.md`: a broad catch
re-wraps *any* failure (DB timeout, connection drop, etc.) as a 404 and leaks
the raw internal error message to the API consumer.

Implemented the standard's documented fix instead: no try/catch; throw
`NotFoundException` only when the repo returns falsy (actual not-found), and
let any other thrown error propagate to Nest's default exception filter.
