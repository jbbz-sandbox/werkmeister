---
"werkmeister-core": minor
"werkmeister": minor
"werkmeister-mcp": minor
---

SW-122: workspaces no longer export `SANDBOX_FEATURE`, the pre-SW-106 name for `WERKMEISTER_FEATURE`. It is gone from the generated `.env`, the compose environment, `werkmeister feature test`'s env and turbo's `passThroughEnv`, and the own-container guard reads only `WERKMEISTER_FEATURE`. A Playwright suite or script that still reads `SANDBOX_FEATURE` must read `WERKMEISTER_FEATURE`; an existing workspace drops the old line at its next `werkmeister workspace init`. The feature-test skill's host command now sets `WERKMEISTER_FEATURE` (the scaffolded config never read the old name). `machine migrate` now lists any workspace whose `.env` has no `WERKMEISTER_FEATURE`.
