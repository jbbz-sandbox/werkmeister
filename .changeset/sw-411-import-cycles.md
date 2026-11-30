---
"werkmeister-core": patch
---

SW-411: werkmeister-core has no import cycles left, so Biome's `noImportCycles` runs with no allow-list. The cycle through the Jira tracker and the Claude harness hooks (SW-188's "Cannot access 'jira' before initialization") is gone with the rest. The bare `werkmeister-core` entry is now `dist/index.js`, which exports the same names as before; `dist/sandbox.js` no longer re-exports the PR lifecycle or the check-in triage.
