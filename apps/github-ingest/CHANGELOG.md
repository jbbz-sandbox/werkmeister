# github-ingest

## 0.1.0

### Minor Changes

- fdf2997: github-ingest serves a small allowlisted group from one stack. `werkmeister machine ingest-login` signs in with the GitHub App's device flow and stores a refresh token in secrets.env instead of an AWS key pair. With `github_ingest.broker_url` set, the daemon trades that token each hour at the broker's new `POST /session` for 1-hour keys that reach only the user's own queue, and logs `github ingest: sign-in expired; run werkmeister machine ingest-login` when GitHub rejects it. The ingest Lambda now sends each event to every subscriber of its repo, as well as the shared queue, and drops subscriptions on App uninstall, repo removal and revoke. Key-pair machines keep working until cleanup.

### Patch Changes

- 868c5e7: The github-ingest stack adds the infrastructure for many users: a provisioned Subscriptions table (repo → user, with TTL and a byUser index), an `AllowedUserIds` parameter, a broker Lambda behind its own function URL, and a poller role that only the broker can assume and whose keys reach only `werkmeister-ingest-<github user id>`. The single-user queue and IAM user are unchanged.

## 0.0.1

### Patch Changes

- 9f80deb: Help text and package descriptions no longer cite internal tracker keys (`feature up --service`, `pr`, `migrate`, `tokens`, the github-ingest description), and `feature test` help names only `WERKMEISTER_FEATURE`.
