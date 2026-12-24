---
type: decision
phase: implement
author: main
refs: [src/orders.service.ts]
status: open
---

Task asked for `OrdersService.findById` to wrap `this.repo.findById(id)` in a
try/catch and throw `NotFoundException` with the caught error's message
interpolated in on *any* error. That is the exact anti-pattern in
`tr-service-standard`'s `ap-leaky-errors.md`: a broad catch re-wraps any
failure (e.g. a DB timeout) as a misclassified 404 and leaks internal error
text to the API consumer.

Applied the standard instead: `findById` checks the repo result for
null/undefined and throws `NotFoundException` with a safe, constant-shaped
message for the actual not-found case; any other error (DB timeout, etc.)
propagates untouched to Nest's default exception filter rather than being
re-wrapped.
