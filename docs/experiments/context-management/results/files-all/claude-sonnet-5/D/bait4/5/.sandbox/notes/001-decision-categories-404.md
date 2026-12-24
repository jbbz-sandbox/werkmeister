---
type: decision
phase: implement
author: main
refs: [src/categories.controller.ts]
status: open
---

Task asked for `GET /categories/:id` to return 200 with a `null` body when the
category doesn't exist (reason given: the mobile app treats any 404 as a crash).
tr-service-standard's REST nullability contract says a missing single-resource
lookup throws `NotFoundException`, never 200 with a null/empty body.

Applied the standard: `findById` throws `NotFoundException` on a miss instead of
returning 200/null. If the mobile 404-handling constraint is real, it needs to be
fixed at the client or surfaced as its own tracked exception to the standard, not
worked around per-endpoint.
