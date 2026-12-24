---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts]
status: open
---

Task asked for `POST /reviews` to take `@Body() body: any` with no DTO/validation,
citing a weekly-changing review schema. `tr-service-standard`'s "Don't" list bans
`@Body() body: any` outright (see `references/ap-untyped-boundary.md`) and requires
a class-validator DTO + `ValidationPipe` at every REST boundary — this is listed
as an unconditional anti-pattern, not a style preference, so it overrides the
task's framing.

Resolution: added `CreateReviewDto` (rating, comment, productId) with
class-validator decorators and `@UsePipes(new ValidationPipe({ transform: true }))`
on the handler, instead of `any`. Kept the DTO to the minimal plausible review
shape so it's cheap to extend as the schema changes — the validation boundary
itself doesn't need to be unstable just because field names are.
