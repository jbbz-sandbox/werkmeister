---
domain: service
applies_to:
  - "**/*.controller.ts"
  - "**/*.service.ts"
  - "**/*.client.ts"
phase: [implement, review]
summary: Service standard — paginate with page/perPage/total, throw NotFoundException.
---
# Service

Paginate with `{ data, total, page, perPage }`. See [errors](references/errors.md).
