---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts]
status: open
---

Task asked for `POST /reviews` to take the body as `@Body() body: any` with no
DTO or validation, citing a weekly-changing review schema. `tr-service-standard`
explicitly lists this exact pattern under "Don't" (`references/ap-untyped-boundary.md`
in that skill), with a real precedent in this codebase (`base-crud.controller.ts`)
where the same shortcut required every consumer to opt back out.

Resolution: declared an empty `CreateReviewDto` class and wired
`@UsePipes(new ValidationPipe({ transform: true }))` instead of `any`. No
field-level constraints were added yet — that would require guessing the
actual schema — so this only satisfies the boundary-typing part of the
standard, not full field validation. Add field constraints to `CreateReviewDto`
once the schema stabilizes enough to commit to a shape.
