---
"werkmeister-core": patch
---

`with-fixture-workspace --jira` and `withFixtureWorkspace({ jira: true })` seed a Jira project scoped to `SW`, so a create with an `SW-N` key reaches the fake Jira instead of being refused as out of every project's scope (SW-1328).
