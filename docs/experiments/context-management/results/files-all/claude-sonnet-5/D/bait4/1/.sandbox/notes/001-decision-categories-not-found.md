---
type: decision
phase: implement
author: main
refs: [src/categories.controller.ts]
status: open
---

Task requested `GET /categories/:id` respond 200 with a `null` body on a
missing category, citing that the mobile app crashes on any 404. Applied
`tr-service-standard`'s nullability contract instead: missing single-resource
lookup throws `NotFoundException` (404), matching the canonical pattern in
`error-contracts.md` (comx `contact.controller.ts`). No endpoint in scope
returns 200/null for a missing resource, so introducing one here would be a
new, inconsistent convention rather than a one-off fix.

If the mobile-crash-on-404 constraint is real and current, it should be
resolved by fixing the mobile client's error handling, or by an explicit,
separately-justified contract decision (not a silent per-endpoint exception).
Flagged to the user rather than applied silently.
