---
"werkmeister": patch
"werkmeister-core": patch
---

`werkmeister machine config --check` compares each Jira project's `issue_statuses` with the statuses its workflow has (`GET /rest/api/2/project/<KEY>/statuses`) and its `board.ready` with the board's columns, and fails on each one Jira lacks, listing the ones it has and saying to set the point to one of them or to `null`. `werkmeister infra connect` and `werkmeister project add` print the same lines without failing. Without the site's API token, or when Jira can't be read, the check is skipped with a line saying so. A status move to a status the workflow lacks still only warns: `pr open` prints `not moved to "<status>": … has no transition` and opens the PR. New fixture option `--jira-statuses` sets the fake Jira's workflow (SW-926).
