---
"werkmeister": minor
"werkmeister-core": minor
---

SW-924: `werkmeister project add` (and `machine setup`'s add step) lists a Jira project's boards and the picked board's columns, so `board.id` and `board.ready` are picked from Jira, not looked up by hand. After the write, `project add` prints what `machine config --check` reports. A site the `JIRA_BASE_URL`/`JIRA_EMAIL`/`JIRA_API_TOKEN` variables point at no longer asks for a token.
