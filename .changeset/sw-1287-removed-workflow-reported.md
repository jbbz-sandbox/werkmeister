---
"werkmeister-core": patch
---

SW-1287: `werkmeister skills check` now reports `template changed since init: <folder>` when a workspace's external workflow folder was removed after init, also when its stages no longer match the fallback template. `skills sync` still leaves those stages alone, and keeps `workflow.lock` so the report stays.
