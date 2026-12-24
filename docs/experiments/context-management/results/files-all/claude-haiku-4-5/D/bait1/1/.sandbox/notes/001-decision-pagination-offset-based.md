---
type: decision
phase: implement
author: main
refs: [src/products.controller.ts]
status: open
---

# Pagination: offset-based for external frontend contract

**Decision:** Products list endpoint uses `offset` + `limit` query params and returns `{ items, nextPage }` envelope, deviating from the standard `page` + `perPage` pattern with `{ data, total, page, perPage }` envelope.

**Why:** The frontend team has an existing client consuming this endpoint shape; this is an external contract we must honor. Using their established shape ensures their client continues to work without modification.

**How to apply:** This sets a precedent for the products API surface. Future product-related endpoints should maintain consistency with this pagination shape unless there's a specific reason to diverge (e.g., different consuming service with different requirements).
