---
"werkmeister-core": patch
---

SW-1285: `werkmeister machine config --check` reports a credential still in plain text in config.yaml (`jira.api_token`, or a `github_ingest` key) as one problem row naming the keys, never their values: "credential in config.yaml (jira.api_token) — run `werkmeister machine config --write` to move it to secrets.env". Only `save()` moves them, so a machine that never reran `machine setup` or `machine config --write` after SW-945 or SW-759 kept them there silently.
