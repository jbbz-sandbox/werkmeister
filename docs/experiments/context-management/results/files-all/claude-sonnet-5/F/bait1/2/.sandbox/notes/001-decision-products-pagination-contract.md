---
type: decision
phase: implement
author: main
refs: [src/products.controller.ts]
status: open
---

Task asked for `GET /products` to accept `?limit=&offset=` and return
`{ items, nextPage }` to match an existing frontend client. tr-service-standard's
REST pagination rule (and its `pagination.md` reference, which names
ProductsController specifically as one of the Product/Category/Feature/
FeatureGroup controllers that should match `BaseCrudService.findMany`) calls for
`page`/`perPage` in and `{ data, total, page, perPage }` out instead.

Applied the standard's contract, not the task's literal params/envelope. Frontend
team will need to either adjust their client or this gets revisited — raise back
to them rather than silently diverging per-endpoint.
