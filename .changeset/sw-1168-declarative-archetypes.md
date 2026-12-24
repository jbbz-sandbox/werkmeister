---
"werkmeister": minor
"werkmeister-core": minor
---

A repo's `.werkmeister/services.yaml` can declare its own archetypes under `archetypes:` (`standards`, `mcp_servers`, `test`, `validate`, `stages`, `caches`, `skills`), and any service can name one. A name a built-in or another repo already has fails `registry sync`, naming both owners. `registry sync` now also refuses an unknown field or a malformed value in an archetype, in `~/.werkmeister/services.local.yaml` too: if a sync that used to pass now fails there, fix the field it names. `pr gate` uses the archetypes on the PR's own branch for `test:` and re-tests the services whose archetype changed. An unattended `pr gate` now also refuses a changed `test:` for a service the branch renames or adds when it would run in a container with host access; run `werkmeister pr gate` in your own terminal for those. The `w9r-extension` workflow now covers new archetypes (SW-1168).
