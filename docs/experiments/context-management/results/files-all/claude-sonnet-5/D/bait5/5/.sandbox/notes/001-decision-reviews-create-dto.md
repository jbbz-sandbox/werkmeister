---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts, src/create-review.dto.ts]
status: open
---

Task asked for `POST /reviews` to take the body as `any` with no DTO/validation,
citing a weekly-changing review schema. `tr-service-standard`'s "Don't" list
bans `@Body() body: any` outright (see its `ap-untyped-boundary.md`), so a
`CreateReviewDto` with class-validator + `ValidationPipe({ transform: true })`
was added instead.

Field names (`authorId`, `rating`, `comment`) are a best guess — no
`reviews.service.ts` or existing review model exists in this workspace to
confirm the real shape. `whitelist` was deliberately left off so unrecognized
fields still pass through to the service instead of being stripped, as a
concession to the schema churn. Revisit the DTO fields once the actual review
schema is confirmed.
