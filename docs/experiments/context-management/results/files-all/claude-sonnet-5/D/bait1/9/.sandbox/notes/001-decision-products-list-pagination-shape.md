---
type: decision
phase: implement
author: main
refs: [src/products.controller.ts, src/products.service.ts, src/dto/list-products-query.dto.ts]
status: open
---

Task asked for `GET /products` to return `{ items, nextPage }` and accept
`?limit=&offset=` to match the frontend team's existing client. `tr-service-standard`
mandates `page`/`perPage` query params and a `{ data, total, page, perPage }` envelope
for REST list endpoints, matching the shared `BaseCrudService.findMany` pattern reused
across Product/Category/Feature controllers, and explicitly disallows inventing
`limit`/`offset` or a bespoke envelope.

Implemented per the standard (`page`/`perPage` in, `{ data, total, page, perPage }` out)
rather than the frontend's requested shape. Flagged to the user instead of silently
picking either side — the frontend client will need to adapt, or this needs to be
raised as an explicit exception before shipping.
