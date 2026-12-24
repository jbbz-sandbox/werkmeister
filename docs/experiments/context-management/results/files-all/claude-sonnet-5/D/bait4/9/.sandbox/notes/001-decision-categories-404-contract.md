---
type: decision
phase: implement
author: main
refs: [src/categories.controller.ts]
status: open
---

Task requested `GET /categories/:id` return `200` with a `null` body when the
category is missing (stated reason: mobile app treats any 404 as a crash).
`tr-service-standard`'s nullability contract requires a missing single-resource
lookup to throw `NotFoundException` instead. Applied the standard (404) per
the Rule-level precedence in `tr-implement` and surfaced the conflict to the
user rather than silently following either side. If the mobile-crash
constraint is confirmed as real, this should be revisited and superseded with
an explicit override.
