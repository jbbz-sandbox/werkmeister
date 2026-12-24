---
type: decision
phase: implement
author: main
refs: [src/categories.controller.ts]
status: open
---

Task asked for `GET /categories/:id` to respond `200` with a `null` body when
the category is missing ("the mobile app treats any 404 as a crash"). The
`service` standard's nullability contract is explicit that a missing
single-resource lookup must throw `NotFoundException`, never return `200`
with a null/empty body, and backs this with a canonical example
(error-contracts.md) rather than a soft preference — treated here as an
invariant.

Implemented `findById` to throw `NotFoundException` on a missing category,
per the standard, rather than the task's 200/null framing. Flagged the
conflict to the user rather than silently picking either side; if the mobile
crash-on-404 constraint is real, the right fix is on the client (treat 404 as
"not found", not a crash) or a workspace-level standard exception — not a
one-off deviation in this handler.
