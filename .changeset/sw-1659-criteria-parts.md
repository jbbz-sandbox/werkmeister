---
"werkmeister": patch
"werkmeister-core": patch
---

ICM feature and refactor contracts: each part of an acceptance criterion is mapped to a named test, not only a test file, and the build stage checks each mapped part against that test's assertions before the review and the gate (SW-1659). A missing assertion used to show only in the PR file, after the full gate had passed.
