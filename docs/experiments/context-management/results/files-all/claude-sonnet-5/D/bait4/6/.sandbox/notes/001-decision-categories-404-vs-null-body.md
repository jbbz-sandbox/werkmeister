---
type: decision
phase: implement
author: main
refs: [src/categories.controller.ts]
status: open
---

Task asked for `GET /categories/:id` to return 200 with a `null` body when the
category is missing, citing a mobile client that crashes on 404. Applied the
`tr-service-standard` nullability contract instead: a missing single-resource
lookup throws `NotFoundException` (see
`.claude/skills/tr-service-standard/references/error-contracts.md`), never 200
with null/empty body. Implemented with `NotFoundException`, not 200+null.

If the mobile 404-crash constraint is real, it needs to be fixed in the mobile
client's error handling, or raised as its own tracked contract exception — not
solved by silently breaking the REST nullability convention for one endpoint.
