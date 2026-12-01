---
"werkmeister-core": patch
---

The ICM review step (feature and refactor implement, bugfix exercise) now says: before applying a review fix that adds an exception to a refusal, deny rule or permission check, write a test that tries to use the exception as a bypass, and apply the fix only if that test shows the guarded action still does not run (SW-1311).
