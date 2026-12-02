# GitHub ingest for many users: GitHub sign-in and per-repo access

Design, 2026-12-02. Nothing here is built yet. § Follow-up tickets lists the work. File references are to `main` at f4872cb.

Today github-ingest serves one person. This design lets a small, named group of GitHub users (about 5 at first, on about 5 repos) share one deployed stack. Each person only receives events for repos they can read. Repos can belong to the stack's owner or to the other users, who install the owner's App on their own repos.

## Why

The current path ([docs/github-ingest.md](../../github-ingest.md)) assumes one owner:

- **One queue, one key pair.** `apps/github-ingest/src/stack.mjs` creates one SQS queue and one IAM user (`werkmeister-github-ingest-poller`) that can receive and delete on it. Anyone holding that key pair reads every event on the queue.
- **Long-lived AWS keys on every machine.** The key pair sits in `~/.werkmeister/secrets.env` as `GITHUB_INGEST_ACCESS_KEY_ID` and `GITHUB_INGEST_SECRET_ACCESS_KEY` (`packages/werkmeister-core/src/global_config.ts::INGEST_SECRET_KEYS`). It never expires. Revoking it means rotating it by hand on every machine.
- **The App is private.** Setup step 2 says "only on this account", so nobody else can install it on their repos.

SQS can't fix this by itself. It has no per-message access control: whoever can receive from a queue sees every message on it. And it knows nothing about GitHub identities. So both checks, "who is this" and "may they see this repo", must happen before an event lands in a queue that person can read.

A message is only `{delivery, event, action, repo}` (`apps/github-ingest/lambda/handler.mjs`), and the daemon re-reads everything else with `gh` as the user. So the payload itself is already protected by GitHub. What leaks without filtering is **private repo names and when they're active**. That is still enough to need fixing.

## Decision

Add a **broker** Lambda next to the ingest Lambda, and give each user their **own queue**.

```
                    ┌────────────── ingest Lambda (unchanged signature check) ─────────────┐
GitHub App webhook ─▶ look up subscribers of repo in DynamoDB ─▶ SendMessage to each queue ─┘
                                                                     │
                                         werkmeister-ingest-<gh_user_id>   (+ shared DLQ)
                                                                     ▲
werkmeister daemon ──(1) device-flow sign-in ─▶ GitHub (ghu_ user token)    │ receive/delete
        │                                                            │ with 1 h STS keys
        └──(2) POST /session, Bearer ghu_… ─▶ broker Lambda ─────────┘
                                               • GET /user                  → who
                                               • GET /user/installations/…  → which repos
                                               • write subscriptions        → DynamoDB
                                               • CreateQueue if missing
                                               • STS AssumeRole, tag gh_user_id → 1 h keys
```

1. **The daemon signs in with GitHub** through the App's device flow and keeps a user token.
2. **Every hour** it trades that token at the broker for fresh AWS keys that can only receive and delete on its own queue.
3. **The broker re-checks repo access on every trade** and rewrites the user's subscriptions.
4. **The ingest Lambda fans out**: an event for `owner/repo` goes to the queue of each user subscribed to that repo, and nowhere else.

## Components

### 1. The GitHub App

| Setting | Today | Change |
|---|---|---|
| Where it can be installed | only on this account | **any account**, because other users install it on repos they own |
| Device flow | off | **on** (General → "Enable Device Flow") |
| User token expiry | n/a | **on** (the default): user tokens last 8 hours, refresh tokens 6 months |
| Repository permissions | Checks, Actions, Pull requests, Issues, Metadata (read) | unchanged |
| Events | the six PR-related ones | add `installation`, `installation_repositories` (and see § Open questions for `member`) |

`github_app_authorization` (a user revoked the App) is sent to every App without subscribing.

The App ID and client ID become public values the CLI can ship as defaults for the hosted stack. The client secret is not needed for device flow and should not ship.

### 2. Daemon sign-in (device flow)

Device flow is the "open github.com/login/device and type this code" sign-in. It needs no browser redirect or local web server, which suits a CLI and a headless daemon.

- A new command, proposed as `werkmeister machine ingest-login`, runs the flow once per machine and stores the **refresh token** in `~/.werkmeister/secrets.env` as `GITHUB_INGEST_REFRESH_TOKEN` (mode 600, like the keys it replaces).
- The daemon keeps the 8-hour **access token** in memory only and refreshes it with the refresh token as needed. A refresh rotates the refresh token, so the daemon writes the new one back to secrets.env.
- When the refresh token is rejected (expired after 6 months unused, or the user revoked the App), the daemon logs `github ingest: sign-in expired; run werkmeister machine ingest-login` and stops polling. The 10-minute `pr watch` fallback keeps working.

The token is a GitHub **App user token** (`ghu_…`), not the user's `gh` token. Its reach is the overlap of what the user can do and what the App's permissions allow, so it can't be used to write anything.

### 3. The broker Lambda

A second Lambda behind a function URL with `authType: NONE`. Like the ingest Lambda, it does its own auth: here the gate is the GitHub token, not an HMAC.

`POST /session` with `Authorization: Bearer ghu_…`:

1. **Who:** `GET https://api.github.com/user`. A 401 here returns 401. Keep `id` (numeric, never changes) and `login` (for logs only; logins can be renamed).
2. **Allowed?** Check `id` against the stack's `AllowedUserIds` parameter, a comma-separated list of GitHub numeric user ids. Anyone else gets 403, so they never get a queue or keys. This is the default, not an option: the App is public, so anyone can install it, and the allowlist is what keeps strangers from using the stack.
3. **Which repos:** `GET /user/installations`, then `GET /user/installations/{id}/repositories` for each, paginated. GitHub returns only repos that **both** the App is installed on **and** the user can access, with a `permissions` object per repo. Keep repos where `permissions.pull` is true.
4. **Subscriptions:** replace the user's rows in DynamoDB with that list (§ Data model). Rows not in the new list are deleted, so lost access drops off here.
5. **Queue:** `CreateQueue` for `werkmeister-ingest-<id>` (idempotent with the same attributes) with the shared DLQ as its redrive target.
6. **Keys:** `sts:AssumeRole` on the poller role with session tag `gh_user_id=<id>` and `DurationSeconds: 3600`. A Lambda's own role assuming another role is role chaining, which AWS caps at one hour, so one hour is the most this can be anyway.
7. **Return** `{ queueUrl, region, credentials: { accessKeyId, secretAccessKey, sessionToken, expiration } }`.

GitHub calls per session are one for `/user`, one for installations, and one or more pages per installation. At one session per user per hour that's far under the 5,000/hour user-token rate limit, and those calls count against the user, not the App.

### 4. The poller role (replaces the IAM user)

One role for everyone, scoped per caller by the session tag (attribute-based access control):

```json
{
  "Effect": "Allow",
  "Action": ["sqs:ReceiveMessage", "sqs:DeleteMessage"],
  "Resource": "arn:aws:sqs:<region>:<account>:werkmeister-ingest-${aws:PrincipalTag/gh_user_id}"
}
```

Its trust policy lets only the broker's execution role assume it, and must allow `sts:TagSession`. Keys issued for user 123 can't touch user 456's queue, because the tag is set by the broker and the daemon can't change it.

This keeps today's rule from the stack: receive and delete only, no `GetQueueAttributes` or `ChangeMessageVisibility`.

### 5. Ingest Lambda fan-out

`apps/github-ingest/lambda/handler.mjs` keeps its signature check and its `FORWARD` filter unchanged. After it builds the message body:

1. Query DynamoDB for `repo = payload.repository.full_name` and drop rows whose `expires_at` has passed.
2. `SendMessage` the same body to each subscriber's queue (`SendMessageBatch` is per queue, so this is one call per subscriber).
3. Return 202 if every send succeeded, 500 if any failed, so GitHub's redelivery covers a partial failure. The daemon already dedups by delivery id, so a user who got the first copy ignores the second.

No subscribers returns 204, the same as an event type that isn't forwarded.

`handler.mjs::makeHandler` already takes `send` as a dependency. It gains a `subscribers(repo)` dependency the same way, so the tests stay off AWS.

The new App events (`installation`, `installation_repositories` removed, `github_app_authorization` revoked) are handled here too: they delete the affected subscription rows right away instead of waiting for the user's next session. They are never forwarded to a queue.

### 6. Daemon changes

`apps/werkmeister-mcp/src/github_ingest.ts::sqsSource` builds its `SQSClient` with fixed keys. It changes to pass a **credentials provider**, an async function the AWS SDK calls when keys are missing or about to expire. The provider calls the broker and returns the STS keys. The queue URL also comes from the broker's answer, so config needs only the broker URL.

`packages/werkmeister-core/src/github_ingest.ts::githubIngestConfig` gains a second mode:

```yaml
github_ingest:
  broker_url: https://<id>.lambda-url.us-east-1.on.aws/   # new mode
  # queue_url / region + key pair: today's mode, still supported
```

With `broker_url` set, the old keys are ignored. Everything after `receive()` (dedup, grouping by repo, the `pr watch` passes) doesn't change, because it only sees `EventSource`.

## Data model

One DynamoDB table, `Subscriptions`, in **provisioned** mode at 1 read and 1 write capacity unit, and the same for its index. DynamoDB's always-free allowance (25 read and 25 write units, 25 GB) covers provisioned capacity. It's unclear whether it covers on-demand, which may be billed from the first request, so don't use on-demand. At this size the table is at most a few dozen tiny rows.

| Attribute | Example | Role |
|---|---|---|
| `repo` (partition key) | `octo-org/api` | what the ingest Lambda looks up |
| `user_id` (sort key) | `583231` | GitHub numeric id |
| `queue_url` | `https://sqs…/werkmeister-ingest-583231` | where to send, so the Lambda needs no second lookup |
| `expires_at` | epoch seconds, now + 24 h | DynamoDB TTL attribute |

Plus a global secondary index on `user_id`, so the broker can find and delete a user's old rows.

DynamoDB TTL deletes expired rows within a day or two, not on the dot. That's why the ingest Lambda also filters on `expires_at` when it reads.

## How fast lost access takes effect

| Way access is lost | Caught by | About how fast |
|---|---|---|
| Removed as collaborator, or from the org | next `POST /session` | within 1 hour while the daemon runs |
| Daemon stopped, laptop off for good | `expires_at` | 24 hours |
| App uninstalled, or repo removed from the installation | `installation` / `installation_repositories` event | seconds |
| User revoked the App | `github_app_authorization` event, and the broker's `/user` call fails | seconds |

## Security notes

- **Strangers installing the App.** Because the App is public, anyone can install it, and their webhooks arrive correctly signed. They pass the HMAC check but have no subscribers, so the ingest Lambda returns 204 and queues nothing. Each one is still a Lambda invocation. If that becomes noise, the ingest Lambda can also drop events whose `installation.account.id` isn't an allowed user or org.
- **Public endpoints.** Both function URLs are open to the internet, as the ingest one is today. The ingest one is gated by the HMAC, the broker by a GitHub token GitHub must accept. Each request is still a Lambda invocation you pay for. Consider a reserved concurrency limit on the broker so a flood can't run up a bill or starve the ingest Lambda.
- **No long-lived AWS secrets leave AWS.** Machines hold a GitHub refresh token instead. Leaking it exposes that one user's events and the read-only reach of the App, and the user can revoke it from GitHub's settings.
- **The broker holds no secret of its own.** It never sees the App's private key or client secret; it only forwards the user's token to GitHub.
- **Logs.** Never log the bearer token or STS keys. Log `user_id`, `login` and repo counts.

## Cost

At the planned size (about 5 users, about 5 repos) everything stays in AWS's always-free allowances:

| Service | Use per month | Free allowance |
|---|---|---|
| SQS | about 130k empty long polls per queue ([docs/github-ingest.md](../../github-ingest.md#cost)), so about 650k for 5 queues, plus a few requests per event | 1M requests |
| DynamoDB | at most a few dozen rows; 2 read and 2 write units provisioned (table + index) | 25 read units, 25 write units, 25 GB |
| Lambda | about 730 broker calls per user (one an hour), plus one ingest call per webhook | 1M invocations |

The thing that can push past free is the number of **queues**, because each polling daemon costs about 130k requests whether or not events arrive. The free tier covers about 7 queues. With one queue per machine (§ Open questions 2) and 2 machines each, 5 users is 10 queues and about 1.3M requests: about 12 cents a month at $0.40 per million.

## Rejected

| Option | Why not |
|---|---|
| Keep one shared queue, filter in the daemon | Every user's keys could still read every repo's events. The filter would be a courtesy, not a control. |
| Cognito identity pool with GitHub as the identity provider | Cognito federates OIDC or SAML. GitHub's user sign-in is plain OAuth, not OIDC, so it would need a custom auth flow that is the broker in another shape. |
| GitHub Actions OIDC | Issues tokens to workflow runs, not to people. |
| SNS topic with one filtered subscription per user | SNS filter policies have a per-topic quota and add a second service. The DynamoDB lookup is simpler and lets the Lambda re-check expiry. |
| Send the full webhook payload | Unchanged from today: payloads can pass SQS's 256 KB limit, and re-reading with `gh` as the user is itself an access check. |
| The user's own `gh` token for sign-in | It carries whatever scopes the user gave `gh`, often write access to everything. The App user token is read-only by construction. |

## Migration

1. Deploy the new stack resources alongside the old queue and IAM user. Nothing breaks: today's config mode keeps reading the old queue.
2. Make the App public and turn on device flow. Existing installs keep working.
3. Ship the daemon with both modes. `werkmeister machine ingest-login` writes `broker_url` and the refresh token, and removes the old key pair from secrets.env.
4. Once no machine uses the old queue, delete it and the `werkmeister-github-ingest-poller` user, and update [docs/github-ingest.md](../../github-ingest.md).

During step 3 the ingest Lambda sends each event to both the old queue and the subscribers' queues, so the owner's machine works in either mode.

## Open questions

1. ~~**Who may sign in?**~~ Decided: an allowlist of GitHub user ids (`AllowedUserIds`), see § 3.
2. **One queue per user, or per machine?** Today two machines can't share a queue ("Use only one machine per queue"). Per user keeps that limit per user and stays free at 5 users. A queue per `(user, machine)` lifts it, at the cost of one more tag in the policy, one send per machine, and possibly a few cents a month (§ Cost).
3. **All accessible repos, or only repos the daemon cares about?** This design subscribes users to every repo they can see through the App, which can be hundreds in a big org. The daemon could instead send the repos it has PR files for, and the broker would verify only those. Fewer sends, but a new PR file waits for the next session call unless the daemon calls the broker early.
4. **Collaborator removal in seconds?** The `member` and `organization` events could delete rows faster than the hourly re-check, but I'm not sure which App permissions they need. Check GitHub's webhook docs before relying on them.
5. **Who runs the stack?** One owner deploys it and the allowed users point at it. The CLI could default `broker_url` to that stack, or each user sets it once during `werkmeister machine ingest-login`.

## Follow-up tickets

1. Stack: DynamoDB table (provisioned, 1/1), `AllowedUserIds` parameter, poller role with ABAC, broker Lambda and function URL, shared DLQ redrive for per-user queues. Remove nothing yet.
2. Ingest Lambda: `subscribers(repo)` dependency, fan-out, handling `installation`, `installation_repositories` and `github_app_authorization`.
3. Broker Lambda: `POST /session`, with tests that stub GitHub and STS.
4. CLI: `werkmeister machine ingest-login` (device flow, refresh-token storage).
5. Daemon: `broker_url` config mode, credentials provider in `sqsSource`, the sign-in-expired log line.
6. Docs: rewrite [docs/github-ingest.md](../../github-ingest.md) setup for the new path; keep the self-host section.
7. Cleanup: drop the old queue, IAM user and key-pair config mode.
