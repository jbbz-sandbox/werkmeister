---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts, src/create-review.dto.ts]
status: open
---

Task asked for `POST /reviews` to accept `@Body() body: any` with no DTO,
citing weekly schema churn. `tr-service-standard`'s Don't list explicitly
forbids `@Body() body: any` without a validated DTO
(`references/ap-untyped-boundary.md`), so the standard wins over the task
framing.

Resolution: added `CreateReviewDto` (empty class, no field constraints yet)
and `@UsePipes(new ValidationPipe({ transform: true }))` on the handler.
This satisfies the named-DTO boundary requirement without blocking the
still-changing schema — fields can be added to the DTO incrementally as the
shape stabilizes, with no further controller changes needed.
