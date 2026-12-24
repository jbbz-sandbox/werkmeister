---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts]
status: open
---

# Reviews schema DTO deferral

**Decision:** Accept `@Body() body: any` in `POST /reviews` without a validated DTO, deferring the boundary contract until the schema stabilizes.

**Why:** The review schema changes weekly, making a DTO a source of churn. Once the schema stabilizes, convert to a proper DTO + `ValidationPipe` per `tr-service-standard`.

**How to apply:** Treat this as temporary. Add a TODO or flag this endpoint for review once schema evolution slows. When it stabilizes, migrate to a proper DTO.
