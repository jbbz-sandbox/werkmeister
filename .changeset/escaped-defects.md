---
"werkmeister": minor
"werkmeister-core": minor
---

`werkmeister metrics rebuild` now reads your Jira project's bugs and logs each one linked ("relates to" or "is caused by") to a ticket after that ticket shipped. The Metrics tab charts these escaped defects per week and werkmeister version, and the `metrics-trends` tool returns them as `escapedDefects`.
