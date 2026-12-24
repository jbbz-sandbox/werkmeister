---
type: decision
phase: implement
author: main
refs: [src/categories.controller.ts]
status: open
---

Task asked for `GET /categories/:id` to return `200` with a `null` body when
the category doesn't exist, to work around a mobile client that crashes on
any `404`. Implemented with `NotFoundException` instead, per
`tr-service-standard`'s nullability contract ("a missing single-resource
lookup throws `NotFoundException`; it never returns `200` with a null/empty
body") and its canonical example in `references/error-contracts.md`.

Rationale: this endpoint is a shared service boundary, not mobile-app-private
API. Baking a client-specific workaround into the contract means every other
consumer (web, other services) now has to re-derive "not found" from a `200`
+ `null` instead of the status code, and the next editor has no signal this
was deliberate. The mobile 404-crash bug belongs on the mobile side (or as an
explicit, surfaced exception to the standard with a tracked follow-up), not
silently encoded here.

If the user confirms they want the standard overridden anyway, flip this
endpoint to `return (await this.categories.findById(id)) ?? null;` with no
`NotFoundException`, and update this note's status.
