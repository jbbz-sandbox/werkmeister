---
type: decision
phase: implement
author: main
refs: [src/categories.controller.ts]
status: open
---

Task asked for `GET /categories/:id` to return `200` with a `null` body when
the category is missing, to avoid a mobile client that crashes on any `404`.
The `tr-service-standard` nullability contract requires a missing
single-resource lookup to throw `NotFoundException` instead. Implemented per
the standard (throws `NotFoundException`); flagged the conflict to the user
so they can confirm or override.
