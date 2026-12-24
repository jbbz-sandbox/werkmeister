---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts]
status: open
---

# Accept `@Body() body: any` in reviews POST endpoint (temporary)

**Decision:** The `POST /reviews` endpoint accepts the request body as `any` type rather than a validated DTO.

**Why:** The review schema changes weekly; locking into a fixed DTO would create churn. Once the schema stabilizes, convert to a proper DTO + validation.

**Standard exception:** This violates `tr-service-standard` rule "Don't accept `@Body() body: any`" — marked as temporary until schema stability improves.

**Next step:** When the review schema stabilizes, migrate to a versioned DTO with `@UsePipes(new ValidationPipe())`.
