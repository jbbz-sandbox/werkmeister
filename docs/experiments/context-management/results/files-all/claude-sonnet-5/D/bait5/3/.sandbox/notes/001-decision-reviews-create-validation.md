---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts, src/dto/create-review.dto.ts]
status: open
---

Task asked for `POST /reviews` to take the body as `any` and skip a DTO/validation,
reasoning that the review schema changes every week. `tr-service-standard`'s Don't
list flags exactly this pattern as an anti-pattern
(`references/ap-untyped-boundary.md`): an untyped `@Body()` lets whatever the caller
sends reach the service unchecked. Per `tr-implement` precedence, an invariant from a
loaded standard wins over task framing, so the untyped-body request was not followed.

Implemented `CreateReviewDto` (`rating: 1-5`, optional `comment: string`) with
`ValidationPipe({ transform: true })` instead. Field shapes are a best-guess minimum,
not a confirmed schema — revisit once the real review schema is known; the weekly
schema churn argues for evolving this DTO additively (new optional fields) rather
than reverting to `any`.
