---
"werkmeister-core": patch
"werkmeister": patch
---

ICM feature research step 1 now lists the tests that read a change indirectly: the snapshot tests of parsed options for a new or changed CLI flag, each test that mocks the whole module for a new export another package calls, and the tests that pin which stages carry a text added to a stage (SW-1380).
