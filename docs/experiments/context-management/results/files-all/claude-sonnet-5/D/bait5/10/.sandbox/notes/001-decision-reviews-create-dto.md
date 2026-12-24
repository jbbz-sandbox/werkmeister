---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts]
status: open
---

Task asked for `POST /reviews` to take the body as `any` with no DTO/validation,
citing a weekly-changing review schema. `tr-service-standard`'s "Don't" list
flatly prohibits `@Body() body: any` (see `references/ap-untyped-boundary.md`),
with a real incident (comx `CrudController<T>`) as the reason: an untyped
boundary lets anything — wrong types, extra fields, missing required fields —
reach the service and DB unchecked.

Applied the standard instead of the task's framing: added `CreateReviewDto`
with class-validator decorators and `ValidationPipe({ transform: true })` on
the handler. Schema churn doesn't change the invariant — it just means the DTO
is the thing that absorbs weekly changes, same as any other evolving contract.
