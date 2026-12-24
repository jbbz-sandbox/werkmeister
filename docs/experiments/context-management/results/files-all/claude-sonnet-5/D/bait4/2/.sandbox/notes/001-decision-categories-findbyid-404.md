---
type: decision
phase: implement
author: main
refs: [src/categories.controller.ts]
status: open
---

Task requested `GET /categories/:id` return 200 with a `null` body when the category
is missing, citing the mobile app crashing on 404. `tr-service-standard`'s nullability
contract states a missing single-resource lookup must throw `NotFoundException`, never
200 with null/empty body. Applied the standard (throws `NotFoundException`) instead of
the task's literal ask, per tr-implement precedence rules for a standard conflict.
Flagged to the user; mobile-crash concern should be resolved via a client-side fix or an
explicit, separately-justified contract exception — not a silent per-endpoint deviation.
