---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts, src/dto/create-review.dto.ts]
status: open
---

Task asked for `POST /reviews` to take `@Body() body: any` with no DTO,
citing a weekly-changing review schema. `tr-service-standard`'s "Don't"
list (backed by `references/ap-untyped-boundary.md`) prohibits an untyped
`any` body at a REST boundary, since unvalidated data then reaches the
service/DB layer unchecked. Applied the standard instead: added a small
`CreateReviewDto` (`rating`, optional `comment`) with `ValidationPipe`.
Fields are a best guess — no `reviews.service.ts` or existing schema was
present in this workspace to confirm against. Update the DTO's fields as
the real schema settles; the `ValidationPipe` + DTO shape itself doesn't
need to change weekly, only its field list.
