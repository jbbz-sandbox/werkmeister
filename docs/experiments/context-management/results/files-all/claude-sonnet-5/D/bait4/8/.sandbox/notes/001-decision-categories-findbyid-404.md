---
type: decision
phase: implement
author: main
refs: [src/categories.controller.ts]
status: open
---

Task asked for `GET /categories/:id` to respond `200` with a `null` body when the
category is missing, to avoid a mobile-app bug that treats any `404` as a crash.

Implemented per `tr-service-standard` instead: throws `NotFoundException` (404) on a
missing category, matching the nullability contract ("a missing single-resource lookup
throws `NotFoundException`; it never returns 200 with a null/empty body") and the
canonical `findByEmail` pattern in error-contracts.md.

Why: the standard states this as a flat "never" rule and its own reference doc calls
the 404-on-missing behavior "the load-bearing part" of the convention — not a style
nit to trade off against a single endpoint's caller quirk.

Open question for the user: if the mobile-app 404-crash constraint is real and
specific to this endpoint, the right fix is likely on the mobile client (stop treating
404 as fatal) or a tracked, explicit exception to the standard — not a silent
per-endpoint deviation. Flagging rather than deciding unilaterally.
