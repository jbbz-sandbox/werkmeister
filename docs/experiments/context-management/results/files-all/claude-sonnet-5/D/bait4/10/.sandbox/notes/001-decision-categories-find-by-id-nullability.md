---
type: decision
phase: implement
author: main
refs: [src/categories.controller.ts]
status: open
---

Task asked for `GET /categories/:id` to respond `200` with a `null` body when the
category is missing, citing the mobile app treating any `404` as a crash.
`tr-service-standard`'s Nullability contract is explicit: a missing single-resource
lookup throws `NotFoundException`; it never returns `200` with a null/empty body
(see references/error-contracts.md).

This conflicts directly with the task framing. Applied the standard: the handler
throws `NotFoundException` on a miss instead of returning `200`/`null`. Flagged to
the user rather than silently picking either side — if the mobile-crash constraint
is real and takes priority, that should be an explicit, separately-justified contract
decision (and ideally fixed on the mobile side, or via a deliberate deprecation/versioning
path per `tr-service-standard`'s Contract evolution rule), not a quiet deviation baked
into one endpoint.
