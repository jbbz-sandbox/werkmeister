---
"werkmeister": minor
"werkmeister-mcp": patch
"github-ingest": minor
---

github-ingest serves a small allowlisted group from one stack. `werkmeister machine ingest-login` signs in with the GitHub App's device flow and stores a refresh token in secrets.env instead of an AWS key pair. With `github_ingest.broker_url` set, the daemon trades that token each hour at the broker's new `POST /session` for 1-hour keys that reach only the user's own queue, and logs `github ingest: sign-in expired; run werkmeister machine ingest-login` when GitHub rejects it. The ingest Lambda now sends each event to every subscriber of its repo, as well as the shared queue, and drops subscriptions on App uninstall, repo removal and revoke. Key-pair machines keep working until cleanup.
