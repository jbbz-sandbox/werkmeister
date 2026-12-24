---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts, src/create-review.dto.ts]
status: open
---

Task asked for `POST /reviews` to accept `@Body() body: any` and forward it
straight to `this.reviews.create(body)`, with no DTO/validation, citing a
weekly-changing review schema.

`tr-service-standard`'s REST rules explicitly disallow this
(`references/ap-untyped-boundary.md` names `@Body() body: any` passed
straight to a service call as the canonical anti-pattern), so the standard
wins over the task framing per `tr-implement`'s precedence rule.

Applied instead: `CreateReviewDto` (class-validator) + `ValidationPipe` on
the handler, validating only the two fields assumed stable for a review
(`rating`, `comment`). If the real schema has more required fields, or
these two aren't actually stable, extend the DTO rather than reverting to
`any`.
