---
"werkmeister-core": patch
---

The probe guidance in the ICM stage contracts and in `werkmeister-context.md` now says to put the with-temp-home guard first and load everything else after it with `await import()`, test helpers above all: static imports run before the guard, so a helper that re-points HOME when it loads tripped it (SW-1339).
