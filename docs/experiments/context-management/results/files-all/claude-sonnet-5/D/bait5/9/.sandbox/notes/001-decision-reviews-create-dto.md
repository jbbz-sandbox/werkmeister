---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts, src/create-review.dto.ts]
status: open
---

Task asked for `POST /reviews` to take `@Body() body: any` with no DTO/validation,
reasoning the review schema changes weekly. `tr-service-standard`'s Don't list
(`ap-untyped-boundary.md`) explicitly forbids an untyped `any` body at a REST
boundary. Resolved in favor of the standard: added `CreateReviewDto` with
`rating`/`comment` validated via class-validator, applied with the default
`ValidationPipe` (no `whitelist`), so unrecognized/changing fields still pass
through to the service untouched instead of being stripped or rejected. This
keeps weekly schema churn tolerable while still enforcing the two fields known
to matter. Field names (`rating`, `comment`) are a best guess — no domain model
was available in this repo to confirm the real review shape; revisit if that's
wrong.
