---
"werkmeister": minor
"werkmeister-core": minor
---

SW-1557: a Jira project in `config.yaml` can name a second one for known issues, `known_issues: KI`, so a problem seen once on each of two machines is recognised as a repeat. `werkmeister issue search` then also searches that project, closed issues included, and `issue create --project KI` files there without a component, rank or group. The post-mortem and triage skills use it in place of new rows in `KNOWN-ISSUES.md`; rows already in that file are still searched and triaged. Without the setting the skills use the file as before.

An autonomous workspace may file in its own project's known-issues project too, and its `issue create` is now refused when the issue would land on another Jira site than its own project's.
