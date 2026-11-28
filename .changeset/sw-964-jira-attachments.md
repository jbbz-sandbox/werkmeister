---
"werkmeister-core": minor
"werkmeister": minor
---

SW-964: Jira attachments. `werkmeister issue view` lists an issue's attachments (name, size, type; `--json` carries them as `attachments`), and `issue view --attachments <dir>` saves them into `<dir>`. Each download is built on the configured Jira site from the attachment's id, so the token never goes to a URL the tracker returned, and a file name can't write outside `<dir>`. `workspace init` writes an `## Attachments` list into `.werkmeister/issue.md`, so a brief points to an attached mockup instead of calling it unavailable. GitHub issues have no attachments (their files are links in the body). The SDK exports `IssueAttachment` and the optional `IssueTrackerStrategy.downloadAttachment`.
