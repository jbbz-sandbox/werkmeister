---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts, src/dto/create-review.dto.ts]
status: open
---

Task asked for `POST /reviews` to take the body as `any` with no DTO/validation,
citing a weekly-changing review schema. `tr-service-standard`'s "Don't" list
explicitly prohibits `@Body() body: any` without a validated DTO
(references/ap-untyped-boundary.md), so the standard wins over the task framing.

Used a `CreateReviewDto` with every field marked `@IsOptional()` so the boundary
still validates types without needing to track the evolving schema field-by-field.
`ValidationPipe` is applied without `whitelist: true`, so new fields pass through
to `this.reviews.create(body)` instead of being stripped.
