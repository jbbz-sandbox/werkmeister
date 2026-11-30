---
"werkmeister-core": patch
---

SW-1176: the ICM current-stage rule lives in one place, `icm_stage.ts`; the workspace card's stage and the metrics stage tag read it, so they can no longer disagree.
