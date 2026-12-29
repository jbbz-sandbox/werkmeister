---
"werkmeister": patch
---

`werkmeister pr watch` no longer wakes a session for a pull request comment that starts with `<!-- werkmeister:quiet`, so a CI job can post a report as a comment without it reading as review feedback.
