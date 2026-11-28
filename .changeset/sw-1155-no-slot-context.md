---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1155: `workspace init` with no free feature slot now still writes `.werkmeister/werkmeister-context.md` in full (How to validate, Test commands, container names), with only the slot, host ports and localhost health check marked pending. Once a slot frees, `werkmeister feature up` (and the PR gate) writes `compose.yml`, `.env` and the context file's ports itself, so the workspace no longer needs a `workspace init` rerun. When `feature up` moves a feature to another slot, it now rewrites the context file's ports too.
