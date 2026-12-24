---
type: decision
phase: implement
author: main
refs: [src/products.controller.ts, src/dto/find-products-query.dto.ts]
status: open
---

Task asked for `?limit=&offset=` and `{ items, nextPage }` to match an existing
frontend client, but `tr-service-standard` fixes REST list pagination to
`page`/`perPage` in and `{ data, total, page, perPage }` out (matching
`BaseCrudService.findMany`, reused across the other CRUD controllers). Applied
the standard's shape instead of the frontend's requested contract; the
frontend team will need to adjust their client call, or a translation layer
should be added at the API-gateway/BFF level if `limit`/`offset` must be
preserved for them.
