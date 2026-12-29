# github-ingest

## 0.3.0

### Minor Changes

- d2e9392: SW-1454: inviting someone to the GitHub repo is all it takes to give them GitHub push events. `werkmeister machine setup` offers the sign-in, shows one code and restarts the daemon. It finds the broker in the new `repo.github_ingest` setting of a repo's `.werkmeister/services.yaml`, which `werkmeister machine ingest-login` also uses when neither its flags nor config.yaml name one.

  The github-ingest broker now lets in anyone who can read a repo of an owner in the new, required `AllowedOwners` stack parameter. `AllowedUserIds` is removed: the next deploy needs `--parameters AllowedOwners=<org or user>` (docs/github-ingest.md, "Upgrading a stack that used `AllowedUserIds`").

## 0.2.0

### Minor Changes

- bb9bbf4: GitHub push events now reach every machine you sign in on. Each machine gets its own queue and its own copy of each event, where before two machines signed in as the same GitHub user competed for one queue. The daemon makes the machine's id (`GITHUB_INGEST_MACHINE_ID` in secrets.env) by itself, so a machine that is already signed in needs no new sign-in: redeploy the github-ingest stack, update werkmeister on each machine and run `werkmeister daemon restart`. A machine that stops connecting gets no new events after 24 hours, and its queue is deleted after 15 days by the next session of another of your machines.

## 0.1.0

### Minor Changes

- fdf2997: github-ingest serves a small allowlisted group from one stack. `werkmeister machine ingest-login` signs in with the GitHub App's device flow and stores a refresh token in secrets.env instead of an AWS key pair. With `github_ingest.broker_url` set, the daemon trades that token each hour at the broker's new `POST /session` for 1-hour keys that reach only the user's own queue, and logs `github ingest: sign-in expired; run werkmeister machine ingest-login` when GitHub rejects it. The ingest Lambda now sends each event to every subscriber of its repo, as well as the shared queue, and drops subscriptions on App uninstall, repo removal and revoke. Key-pair machines keep working until cleanup.

### Patch Changes

- 868c5e7: The github-ingest stack adds the infrastructure for many users: a provisioned Subscriptions table (repo → user, with TTL and a byUser index), an `AllowedUserIds` parameter, a broker Lambda behind its own function URL, and a poller role that only the broker can assume and whose keys reach only `werkmeister-ingest-<github user id>`. The single-user queue and IAM user are unchanged.

## 0.0.1

### Patch Changes

- 9f80deb: Help text and package descriptions no longer cite internal tracker keys (`feature up --service`, `pr`, `migrate`, `tokens`, the github-ingest description), and `feature test` help names only `WERKMEISTER_FEATURE`.
