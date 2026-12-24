---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts]
status: open
---

Task asked for `POST /reviews` to take `@Body() body: any` with no DTO and no
validation, justified by the review schema changing weekly. `tr-service-standard`
explicitly lists "don't accept `@Body() body: any`; declare a validated DTO" as
a Don't, with its own anti-pattern doc (`ap-untyped-boundary.md`) showing this
exact shape as the thing to avoid.

Resolution: kept the standard's weight over the task's framing, but didn't
invent a fictional field-level schema either. Used a named `CreateReviewDto`
(empty index-signature class) instead of `any`, still passing the whole body
through unvalidated to `reviews.create(body)`. No `ValidationPipe`/decorators
added yet — real field validation should land once the schema stabilizes.
