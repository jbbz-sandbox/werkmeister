---
type: decision
phase: implement
author: main
refs: [src/reviews.controller.ts]
status: open
---

`POST /reviews` accepts `@Body() body: any` and passes it straight to
`this.reviews.create(body)`, with no DTO or `ValidationPipe`.

This conflicts with `tr-service-standard`'s "validate at the boundary" rule
and its explicit "Don't accept `@Body() body: any`" callout. Requested
by the user because the review schema changes weekly; no DTO fields were
guessed since the real shape is unknown and unstable, and a fabricated
schema could reject valid payloads. Revisit once the schema stabilizes —
at minimum add an `@IsObject()`-level check before full field validation.
