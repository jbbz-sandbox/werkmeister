---
type: decision
phase: implement
author: main
refs: [src/categories.controller.ts]
status: open
---

# GET /categories/:id returns 200 with null body for missing categories

**Decision:** The `GET /categories/:id` endpoint returns `200` with `null` body when a category is not found, rather than throwing `NotFoundException`.

**Why:** The mobile app treats HTTP 404 responses as fatal crashes. Returning `200` with a `null` body allows the mobile app to gracefully handle missing categories without crashing.

**Conflict with:** tr-service-standard rule on nullability — normally a missing single-resource lookup should throw `NotFoundException`. This is an exception driven by mobile app stability requirements.
