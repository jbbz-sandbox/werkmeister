---
"werkmeister": minor
"werkmeister-core": minor
---

SW-1631 The built-in archetypes ask for more coding standards: `security`, `typescript` and `migrations` on `node-service`; `security`, `typescript` and `cli` on `node-tool`; `security` and `typescript` on `mcp-client`; `typescript` on `node-web` and `react-19`. To get them, update your standards checkout and run `werkmeister registry sync`; an existing workspace changes at its next `werkmeister workspace init`. A repo opts out by name with `standards_remove` in its fragment. When your standards tree lacks a standard that werkmeister's own defaults name, `werkmeister standards check` now warns instead of failing. A name in `standards_remove` still fails the check on a machine whose tree lacks that standard.
