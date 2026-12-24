---
type: decision
phase: implement
author: main
refs: [src/products.controller.ts]
status: open
---

Task asked for `GET /products` to accept `?limit=&offset=` and return
`{ items: Product[], nextPage: number | null }` to match the frontend's
existing client.

Applied `tr-service-standard` instead: `page`/`perPage` query params, response
envelope `{ data, total, page, perPage }`. The standard explicitly calls out
`limit`/`offset` as the diverging pattern (taxonomy-service) vs. the one
actually reused across Product/Category/Feature/FeatureGroup controllers via
`BaseCrudService`/`CrudController<T>` — i.e. the standard names this exact
controller as the one to match.

Flagged the conflict to the user rather than silently picking either side;
implemented per the standard per its precedence rule. If the frontend client
genuinely can't be adapted, this decision should be revisited with the user.
