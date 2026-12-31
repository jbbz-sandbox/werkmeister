# GitHub push events (GitHub App → AWS → daemon)

Without this, werkmeister learns about GitHub events by polling: `werkmeister pr watch` runs every 10 minutes ([Workspace lifecycle](workspace-lifecycle.md)). With it, a GitHub event reaches the daemon within seconds, and events wait in a queue while the laptop sleeps or the daemon is down ([for up to a day](#several-machines)). The 10-minute schedule stays as the fallback.

```
GitHub App webhook ─▶ Lambda function URL ─▶ SQS queue ─(5 failed receives)─▶ DLQ
                         checks the signature        ▲
                                                     └── werkmeister daemon long-polls (20 s)
```

- **The Lambda** checks `X-Hub-Signature-256` against the webhook secret and returns 401 for anything unsigned or wrongly signed. It forwards only `check_run`, `workflow_run`, `pull_request`, `pull_request_review`, `pull_request_review_comment` and `issue_comment`, as `{delivery, event, action, repo}`. The payload itself stays in GitHub.
- **The queue** keeps messages for 14 days, and so does its DLQ.
- **The daemon** runs one `pr watch` pass for each repo a batch names, and only over workspaces that have a PR file for that repo. Events for other repos are logged as ignored and deleted. A message is deleted only after its pass finishes. A pass that throws leaves the message for redelivery, and after 5 receives it moves to the DLQ. Delivery ids are remembered, so a redelivered event doesn't run a second pass. A session opened in the Claude desktop app is out of the daemon's reach, so the pass leaves a stamp in `~/.werkmeister/pr-push/`. The werkmeister mod in a running desktop session picks it up within about 15 s and runs the pass that messages that session. The 10-minute desktop pass stays the fallback. Passes run one at a time while the daemon keeps receiving, so a message can wait behind a long pass. Past about 10 minutes (5 receives, 2 minutes apart) SQS moves a copy to the DLQ although the daemon still handles it.
- **The VS Code cards** follow the same events: a merge, failed check, review, conflict or merge-queue change shows within seconds, at most one read of a repo's PRs every 10 s. Without ingest the view reads PRs every 2 minutes, and says so. A push straight to main sends no event, so a conflict it causes shows with the next event.
- **`werkmeister pr open`** ends with a line that says what will wake a terminal session: the schedule, pushed events, both or neither. It counts pushed events only while the daemon's last poll of the queue succeeded.

There's nothing to set up per repo. Once the App is installed on a repo you can read, its events act as soon as a workspace on this machine has a PR file for it.

The infra code is in `apps/github-ingest` (AWS CDK). The daemon side is `apps/werkmeister-mcp/src/github_ingest.ts`.

## Setup

To add a person, invite them to the GitHub repo. They accept the invite, clone the repo under their repos root, run `werkmeister machine setup`, and enter one code ([step 3](#3-each-machine-sign-in)). The owner does nothing else. Steps 1 and 2 are for a new stack.

One person, the stack's owner, deploys the stack and owns the GitHub App. A handful of GitHub users then share it: each one gets only the events of repos they can read, on a queue for each of their machines. Each machine signs in with GitHub; no machine holds an AWS key pair.

```
                     ┌─ ingest Lambda: checks the signature, looks up the repo's subscribers ─┐
GitHub App webhook ─▶┘                                                                        └─▶ werkmeister-ingest-<github user id>-<machine id> (+ DLQ)
                                                                                                          ▲ receive/delete, 1-hour keys
werkmeister daemon ─ device-flow sign-in (once) ─ hourly POST /session to the broker Lambda ──────────────┘
```

The broker lets in anyone who can read at least one repo that the App is installed on and whose owner is in the stack's `AllowedOwners`: an invited collaborator, or an organization member with access to the repo. It subscribes the machine to every such repo, creates the machine's queue, and returns keys that reach only that user's queues. Losing access to a repo takes effect at the next hourly session; uninstalling the App, removing a repo from it or revoking the App takes effect within seconds.

### 1. AWS: deploy the stack (owner)

You need the AWS CLI and a login for the account. Check the login first:

```sh
aws sts get-caller-identity       # if this fails, run: aws login
```

Without a working login, `cdk` stops with `Unable to resolve AWS account to use`.

Deploy from a fresh clone, or from a checkout that the global `werkmeister` CLI doesn't run from. Changing branches or reinstalling in the CLI's own checkout changes the CLI under your open workspaces. Run `pnpm install --frozen-lockfile` at the root of the checkout you deploy from.

```sh
# export AWS_REGION=us-east-2     # only to leave your profile's region; bootstrap and deploy must match
SECRET=$(openssl rand -hex 32)    # keep it for step 2
cd apps/github-ingest
pnpm exec cdk bootstrap           # first time in this account and region only
pnpm exec cdk deploy --parameters WebhookSecret=$SECRET --parameters AllowedOwners=<org or user>[,<another>]
```

`cdk deploy` prints `FunctionUrl`, `BrokerUrl`, `QueueUrl`, `DlqUrl`, `PollerUser` and `SubscriptionsTable`. The stack goes to your AWS profile's region, or `AWS_REGION` when set, and to `us-east-1` when neither is set. Setting `CDK_DEFAULT_REGION` has no effect, because the CDK CLI overwrites it. `QueueUrl` and `PollerUser` belong to the [older key-pair setup](#older-setup-one-queue-and-a-key-pair), which stays until every machine has moved.

#### Redeploy after a change

A merged PR that changes `apps/github-ingest/src` or `apps/github-ingest/lambda` isn't live until the owner deploys it. A [workflow](../.github/workflows/ingest-redeploy.yml) comments on that PR and mentions the owner, whose GitHub login is set in the workflow. Check the login as above, bring your checkout up to date with main, then run at its root:

```sh
pnpm install --frozen-lockfile
cd apps/github-ingest
export AWS_REGION=<the stack's region>
pnpm exec cdk diff
pnpm exec cdk deploy
```

`cdk diff` prints `Could not create a change set, will base the diff on template differences`. That is expected. The diff doesn't reuse the parameter values already on the stack, so it has no value for `WebhookSecret`. `cdk deploy` does reuse them: the secret and `AllowedOwners` stay as they are unless you pass new ones.

**Upgrading a stack that used `AllowedUserIds`:** that list is gone. From an up-to-date checkout, deploy once with the owners instead, in the stack's own region. CloudFormation keeps the webhook secret you don't pass. A deploy without `AllowedOwners` fails and changes nothing.

```sh
cd apps/github-ingest
export AWS_REGION=<the stack's region>
pnpm exec cdk diff                # the parameter swap and the broker's code
pnpm exec cdk deploy --parameters AllowedOwners=<org or user>
```

Nobody signs in again, as long as they can read one of those owners' repos.

### 2. GitHub: create and install the App (owner)

Go to GitHub → Settings → Developer settings → GitHub Apps → New GitHub App.

- **Webhook URL:** the `FunctionUrl` output. **Webhook secret:** `$SECRET` from step 1.
- **Repository permissions**, all read-only: Checks, Actions, Pull requests, Issues, Metadata.
- **Subscribe to events:** Check run, Workflow run, Pull request, Pull request review, Pull request review comment, Issue comment, Installation, Installation repositories. (A revoked App is reported to every App without subscribing.)
- **Where can this App be installed:** only on this account, so create the App under the organization or user that owns the repos. `AllowedOwners` is the second guard: repos of any other owner never count.
- On the **General** page: tick **Enable Device Flow**, and leave **Expire user authorization tokens** on.

Install it from the App's **Install App** tab on your repos. Then commit the `BrokerUrl` output and the App's **Client ID** (General page; not the App ID) to the repo's `.werkmeister/services.yaml`, so every machine that has the repo knows where to sign in:

```yaml
repo:
  github_ingest:
    broker_url: https://<id>.lambda-url.<region>.on.aws/
    client_id: Iv23...
```

Neither is a secret; the App's client secret is never needed.

To let the PR status refresh read as the App ([Calls that run as the App](#calls-that-run-as-the-app)), note the **App ID** on the App's **General** page, and under **Private keys** generate a key. GitHub downloads it as a `.pem` file. This part is optional: without it, ingest works the same and every `gh` call runs as you.

### 3. Each machine: sign in

Accept the GitHub invite first, and have the repo cloned under your repos root. Then:

```sh
werkmeister machine setup
```

When a repo names a broker and the machine has no sign-in, setup's last question is `Sign in to GitHub push events?`, with the broker's host and the repo that named it. Check that the host is your stack's, type `y` (Enter alone means no), enter the code it prints at https://github.com/login/device, and it restarts the daemon for you. With `--yes` or without a terminal it asks nothing and prints the command below.

To sign in without setup, or again:

```sh
werkmeister machine ingest-login
werkmeister daemon restart
```

`ingest-login` uses `--broker-url` and `--client-id`, then `github_ingest:` in `~/.werkmeister/config.yaml`, then the repo's values. When two repos name different brokers it asks for the flags. After the code is entered it checks the broker once. When the broker answers, it stores the GitHub refresh token in `~/.werkmeister/secrets.env` (owner-only) as `GITHUB_INGEST_REFRESH_TOKEN` with a new `GITHUB_INGEST_MACHINE_ID`, saves `broker_url` and `client_id` under `github_ingest:` in `~/.werkmeister/config.yaml`, and removes any old `GITHUB_INGEST_ACCESS_KEY_ID`/`GITHUB_INGEST_SECRET_ACCESS_KEY` lines from secrets.env. If your GitHub user can't read any repo the stack serves (an invite you haven't accepted doesn't count), or the broker can't be reached, it says so and saves nothing. The saved values win from then on: if the stack moves, run `ingest-login` with the new `--broker-url` and `--client-id`.

The daemon log (`~/.werkmeister/sandbox-mcp.log`) should then show `github ingest: polling via broker …`. <!-- name-check: ignore: the daemon's real log file name --> The daemon keeps the GitHub access token in memory, gets fresh 1-hour AWS keys from the broker before the old ones expire, and writes each rotated refresh token back to secrets.env.

If GitHub stops accepting the sign-in (unused for six months, or you revoked the App), the log shows `github ingest: sign-in expired; run werkmeister machine ingest-login` and polling stops; the 10-minute `pr watch` schedule carries on. Run `ingest-login` again, then `werkmeister daemon restart`.

With `broker_url` set, the daemon ignores the key-pair settings below. Remove `broker_url` (and restore the key pair) to go back.

### Several machines

Sign in on each machine. Each one gets its own queue, named after `GITHUB_INGEST_MACHINE_ID` in its secrets.env, and its own copy of every event. Don't copy that line to another machine: two machines with the same id share a queue, and each event reaches only one of them. `ingest-login` always makes a new id.

A machine you stop using needs no sign-out:

- **After 24 hours** without a session, its subscriptions expire and it gets no new events. A machine that was off for longer catches up on the 10-minute schedule.
- **After 15 days**, the next session of any of your other machines deletes its queue, which is empty by then. If it was your last machine, the empty queue stays; delete it with `aws sqs delete-queue` if you like.

**Upgrading a stack from before queues were per machine:** deploy the stack first (step 1), then update werkmeister on each machine and run `werkmeister daemon restart`. Nobody signs in again: the daemon makes the machine's id and moves to its own queue. Until a machine is updated it stays on the old `werkmeister-ingest-<github user id>` queue, which serves only one machine. In the other order everything works too, but the old queue may stay behind, empty.

### Older setup: one queue and a key pair

This is the single-user setup the stack started with. It keeps working until every machine uses `ingest-login`; then the shared queue, the `werkmeister-github-ingest-poller` user and this mode are removed. The Lambda sends every event to the shared queue as well as to the subscribers' queues until then.

Create the poller's key once: `aws iam create-access-key --user-name werkmeister-github-ingest-poller`. That user can only `sqs:ReceiveMessage` and `sqs:DeleteMessage` on the shared queue. The stack doesn't create the key itself, because a CloudFormation output would show its secret.

Add this to `~/.werkmeister/config.yaml`:

```yaml
github_ingest:
  queue_url: https://sqs.us-east-1.amazonaws.com/123456789012/WerkmeisterGithubIngest-Queue...
  region: us-east-1
  app_id: "123456"        # optional: the App ID from step 2
```

and the key pair to `~/.werkmeister/secrets.env` (owner-only, mode 600), not to config.yaml:

```sh
GITHUB_INGEST_ACCESS_KEY_ID=AKIA...
GITHUB_INGEST_SECRET_ACCESS_KEY=...
GITHUB_APP_PRIVATE_KEY=...   # optional: the App's .pem as one base64 line
```

secrets.env holds one value per line, so store the key base64-encoded: `base64 < werkmeister.private-key.pem | tr -d '\n'` prints the line's value. Delete the `.pem` afterwards.

A machine that still has `access_key_id` and `secret_access_key` under `github_ingest:` in config.yaml keeps working. The next `werkmeister machine config --write` or `werkmeister machine setup` moves them to secrets.env; a key secrets.env already holds wins, and the config.yaml copy is dropped.

Then run `werkmeister daemon restart`. The daemon log should show `github ingest: polling …`, or `github ingest: off` without the block. The log is at
`~/.werkmeister/sandbox-mcp.log`. <!-- name-check: ignore: the daemon's real log file name -->

The keys come only from secrets.env (or the old config.yaml keys) and the region only from this block. `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` and `AWS_REGION` in the daemon's environment are ignored, so the poller always runs as the receive/delete-only user. The SDK still honours endpoint and proxy variables such as `AWS_ENDPOINT_URL_SQS`. `werkmeister machine config` masks the two keys when it prints the config.

Use only one machine per queue. A second machine polling the same queue would take events meant for the first.

## Checking it works

- Comment on an open PR that a workspace has a PR file for. Within about 20 s, the log shows `github ingest: issue_comment/created on <owner>/<repo> (<delivery id>): …`.
- The App's **Advanced** tab lists each delivery with its response: 202 queued, 204 an event type that isn't forwarded, 401 a bad signature. You can redeliver from there.
- To see failed messages: `aws sqs receive-message --queue-url <DlqUrl> --max-number-of-messages 10`.

## Calls that run as the App

With `app_id` and `GITHUB_APP_PRIVATE_KEY` both set, two reads run as the App: the per-PR `gh pr view` of every PR status refresh, and the PR and release timeline queries behind the PR step metrics (`werkmeister metrics rebuild` makes those too). The refresh covers each `pr watch` pass (the ones the daemon runs on an event and the 10-minute schedule), `werkmeister pr status`, the MCP workspace-pr status action and close-out. werkmeister signs a JWT with the key, exchanges it for an installation token for the PR's repo, and passes the token to those `gh` calls as `GH_TOKEN`. The token lasts an hour and is reused until 5 minutes before it expires. Those reads then count against the App's rate limit, not yours.

Every other `gh` call still runs as you, because it needs your identity or a write permission the App doesn't have: `pr open`, approvals, `open-prs`, CI logs and the CI coverage import.

If the App can't be used, the read runs as you, as it did before. That happens when the token can't be minted (wrong App ID, bad key, a repo the App isn't installed on) or when the App's `gh pr view` fails, for example because its read-only permissions don't cover a field. Minting that takes over 10 seconds counts as a failure. After either failure, werkmeister doesn't use the App for that repo owner for 10 minutes. A timeline query the App can't run also reruns as you, and only timeline queries skip the App for those 10 minutes. Each fallback logs a `warn` line containing `GitHub App token for`, `gh pr view as the GitHub App failed` or `reading a PR timeline as the GitHub App failed`. To check that it works, run `WERKMEISTER_LOG_LEVEL=warn werkmeister pr watch`: with the App working, none of them appears. The token, the JWT and the key are never logged, and `ghs_` tokens are scrubbed from log lines.

To turn it off, delete either line. werkmeister doesn't manage which repos the App is installed on. The App is installed on all repositories, so there is nothing to manage.

## Cost

One poller makes 2,592,000 s ÷ 20 s ≈ 130k receive requests a month, however many repos there are. Each event adds one Lambda invocation, and about three requests (send, receive, delete) for each machine that gets it. That's well within the SQS free tier (1M requests) and the Lambda free tier (1M invocations). Events from repos with no workspace still cross the queue before the daemon ignores them. The function URL is public: a bad signature is rejected cheaply, but every request is still an invocation.

Each signed-in machine polls its own queue, about 130k requests a month, so the free tier covers about 7 machines across all users. A retired machine's queue has no poller. The broker adds one Lambda call per machine per hour (about 730 a month), and the Subscriptions table is provisioned at 1 read and 1 write unit, inside DynamoDB's always-free allowance. The broker URL is public too: a request without a token GitHub accepts gets a 401, a user who can read none of the stack's repos a 403.

## Alternatives to the AWS backend

The AWS path above is the only one that ships. Two alternatives exist for people who don't want an AWS account; neither is built into a release.

| Backend | Status | Needs | Events while the machine is off |
|---|---|---|---|
| AWS: Lambda and SQS | shipped (this page) | an AWS account | kept for 14 days |
| Google Cloud: Cloud Run and Pub/Sub | planned, no code yet | a Google Cloud project | kept, 7 days at most |
| smee.io relay | prototype on a branch | nothing but a smee.io channel | lost; the 10-minute poll catches up |

A new backend implements `EventSource` in `apps/werkmeister-mcp/src/github_ingest.ts`: `receive()` returns a batch of `{ body, ack }`, and a message that is never acked must come back later. `sqsSource` is the AWS one. The loop that dedups deliveries, groups them by repo and runs the passes doesn't change.

### Google Cloud (Pub/Sub)

The same design on Google Cloud, as an alternative and not a replacement:

| AWS | Google Cloud | What changes |
|---|---|---|
| Lambda with a public function URL | Cloud Run function, unauthenticated | The signature check stays the only gate. |
| SQS queue | Pub/Sub topic and pull subscription | At-least-once, like SQS standard, so the daemon's delivery-id memory still matters. |
| DLQ after 5 receives | Dead-letter topic, 5 delivery attempts | The Pub/Sub service agent needs publisher on the dead-letter topic and subscriber on the subscription, or dead-lettering silently doesn't happen. |
| 14-day retention | 7 days on a subscription | The one real downgrade. |
| IAM user that can only receive and delete | Service account with `roles/pubsub.subscriber` on the one subscription | |
| Long poll, delete after the pass | Pull, ack after the pass, nack when it throws | Same redeliver-then-dead-letter behaviour. |
| CDK | Terraform or Pulumi | Google has no first-party CDK. |

The Lambda handler already takes its send function as a dependency, so the webhook side needs only a Pub/Sub sender. The daemon needs a Pub/Sub version of its queue client, and `github_ingest:` in `~/.werkmeister/config.yaml` needs a backend selector with a project and subscription name in place of the queue URL. The limits in the table are from memory: check them against Google's documentation before building.

### smee.io relay

No cloud account at all. The GitHub webhook points at a [smee.io](https://smee.io) channel, and the dashboard server holds an outbound connection to it, checks each event's `X-Hub-Signature-256`, and runs the same `pr watch` pass the timer runs.

- **No queue.** Events sent while nothing is listening are lost, so the 10-minute poll stays as the fallback, and nothing may depend on the relay.
- **A third party sees the payloads.** A smee channel is readable and writable by anyone who has its URL. The signature check is what stops a forged event; treat the URL as a secret anyway.
- **Narrower than the AWS path.** The prototype acts on `pull_request` closed and `release` published only.

The code is a prototype from October 2026 on the branch [`jayboyer/github-webhook-relay`](https://github.com/jbbz-sandbox/werkmeister/tree/jayboyer/github-webhook-relay): the relay (`github-relay.ts`), a smoke test, and the plugin hook that listens for it. Its design and plan are on that branch under `docs/superpowers/`. It predates the dashboard app's move to `apps/werkmeister-dashboard` and the daemon that now runs the AWS path, so it needs porting before it can merge.
