## Description

**What it does:**

1. Signs this machine in to a shared github-ingest stack with the GitHub App's device flow: it prints a code to enter at github.com/login/device and waits
2. Asks the broker for a session, to check that this GitHub user may use the stack
3. When the broker answers, stores the refresh token in `~/.werkmeister/secrets.env` as `GITHUB_INGEST_REFRESH_TOKEN` (owner-only) with a new `GITHUB_INGEST_MACHINE_ID`, which gives this machine its own event queue
4. Saves the broker URL and client ID it used under `github_ingest:` in config.yaml
5. Removes the old `GITHUB_INGEST_ACCESS_KEY_ID`/`GITHUB_INGEST_SECRET_ACCESS_KEY` lines from secrets.env, since the daemon no longer needs them

No AWS key pair is ever written. The daemon trades the stored token at the broker each hour for 1-hour keys that reach only your own machines' queues.

**When to use:**
- Once per machine, then `werkmeister daemon restart`. `werkmeister machine setup` offers the same sign-in and restarts the daemon itself
- When the daemon log shows `github ingest: sign-in expired; run werkmeister machine ingest-login`

With neither flag, the values come from config.yaml, else from `repo.github_ingest` in a checked-out repo's `.werkmeister/services.yaml`. When two repos name different brokers, pass both flags.

If the broker refuses your GitHub user (no access to a repo the stack serves, or an invite you haven't accepted) or cannot be reached, the command exits 1 and saves nothing: the daemon keeps any key pair it has. See docs/github-ingest.md.
