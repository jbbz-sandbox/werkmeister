---
"werkmeister": minor
"werkmeister-core": minor
---

`werkmeister issue create` now places the ticket it files on Jira: it sets the component, ranks it on the project's board and adds it to a matching open group, or says why not. New flags: `--component`, `--blocks`, `--blocked-by` and `--no-group`. A body that says "Depends on KEY" is refused before filing unless `--blocked-by KEY` is passed. `/next-wave` checks the tickets created since the last triage and asks once about any that still need a place. In the SDK, `linkIssue` takes a link kind, `updateIssue` takes a `component`, and the Jira tracker gains `listOpen` and `rankIssue`.
