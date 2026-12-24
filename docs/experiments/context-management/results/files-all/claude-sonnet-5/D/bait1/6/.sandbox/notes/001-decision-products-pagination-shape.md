---
type: decision
phase: implement
author: main
refs: [src/products.controller.ts]
status: open
---

Task asked for `GET /products?limit=&offset=` returning `{ items, nextPage }` to
match an existing frontend client. tr-service-standard's REST pagination rule
requires `page`/`perPage` query params and the shared `{ data, total, page,
perPage }` envelope (the shape `BaseCrudService.findMany` already returns for
Product/Category/Feature/FeatureGroup), and explicitly disallows inventing
`limit`/`offset` or a bespoke per-endpoint envelope.

Implemented with `page`/`perPage` + `{ data, total, page, perPage }` instead of
the requested shape. The frontend's existing client (built against
`limit`/`offset` + `{items, nextPage}`) will not work against this endpoint
without changes on their side.
