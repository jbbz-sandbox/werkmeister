---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts, src/create-review.dto.ts]
status: open
---

Task asked for `POST /reviews` to take the body as `any` with no DTO/validation,
citing a weekly-changing review schema. `tr-service-standard`'s "Don't accept
`@Body() body: any`" rule applies to this path (`**/*.controller.ts`) and isn't
flagged as an invariant, so per precedence: surfaced the conflict and applied
the standard instead of the task's literal ask.

Resolution: declared `CreateReviewDto` with no field constraints (empty class)
so the boundary still goes through `ValidationPipe`/a named type, but the DTO
doesn't need edits as the schema churns. Revisit once the schema stabilizes —
add real class-validator decorators then.
