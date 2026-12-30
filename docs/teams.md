# Werkmeister for teams

The rest of these docs assume one developer on one machine. This page covers what changes when several people use Werkmeister on the same repos and tracker: what already works, what works only partly, and what is planned. Each section starts with its status.

| Section | Status |
|---|---|
| [What a team shares, and what stays on your machine](#what-a-team-shares-and-what-stays-on-your-machine) | works today |
| [The organization repo](#the-organization-repo) | works today |
| [Team DORA metrics](#team-dora-metrics) | works today |
| [Onboarding a teammate](#onboarding-a-teammate) | works today |
| [Ownership and handoff](#ownership-and-handoff) | partial |
| [Review](#review) | works today |
| [Waves across people](#waves-across-people) | planned |
| [Standards governance](#standards-governance) | works today |
| [Security](#security) | works today |

## What a team shares, and what stays on your machine

**Status: works today**

Werkmeister keeps team context in git and in the tracker. Machine state stays on the machine.

| Scope | What | Where it lives | How a teammate gets it |
|---|---|---|---|
| Team | Coding standards | [The organization repo](#the-organization-repo), which each machine points at with `overrides.standards_dir` | `git pull` in the organization repo at the start of a wave. Each workspace's `_shared/standards.md` points at it and doesn't copy it |
| Team | Archetypes, work types and skills that several repos use | The organization repo's `.werkmeister/` folder | The same `git pull`, then `werkmeister registry` for archetypes. New workspaces get the new versions |
| Per repo | Services, ports, tests, release rules | The repo's `.werkmeister/services.yaml` fragment ([Registry fragments](registry-fragments.md)) | `git pull`, then `werkmeister registry` merges it into the machine registry |
| Per repo | Team work types with their own stages | `<repo>/.werkmeister/workflows/<type>/` ([ICM workflows](icm-workflows.md)) | `git pull` |
| Per workspace | The run's record: stage outputs, PR files, `postmortem.md`, `closeout.md`, `usage.json`, `metrics.jsonl` | The workspace's record branch in the workspace repo | Fetch the branch. Close-out pushes it ([Close-out](workspace-lifecycle.md#close-out)) |
| Per workspace | PR rules, standards pointers, how to file issues | `_shared/` on the record branch | Same as the record |
| Per project | Tracker, its scope and statuses | The tracker itself, and `.werkmeister/projects.yaml` in the organization repo ([Shared projects](configuration.md#shared-projects)) | `git pull` in the organization repo. Each person's `~/.werkmeister/config.yaml` adds their email, their default project and any override |
| Per machine, never shared | Config, secrets, tracker credentials, ports and slots, `services.local.yaml`, the metrics event log (except each closed run's own events, which close-out pushes as `metrics.jsonl` on its record branch), Claude Code transcripts | `~/.werkmeister/` and the harness's own folders | Nothing. Each person sets these up on their own machine |

Post-mortems close the loop: when a run's `postmortem.md` names a change to a standard, the post-mortem shows you the edit, then opens a PR to the standards repo ([Post-mortem](workspace-lifecycle.md#post-mortem)). Once the PR merges, the change reaches each machine at its next wave start, when its standards checkout is pulled ([Where standards live](code-style-guide.md#where-standards-live)).

### A shared dev cluster

**Status: partial**

Several people can work against one Kubernetes baseline. `werkmeister infra intercept` reroutes only requests that carry `x-feature: <feature>` to that person's laptop, so teammates and baseline traffic don't see the intercept ([`werkmeister infra intercept`](cli-reference.md#werkmeister-infra-intercept), [Topology](topology.md)). Each person runs their own intercepts, and nothing yet shows a team which features are intercepted.

## The organization repo

**Status: works today**

One git repo holds the config your whole team shares. Each machine has one checkout of it, and `overrides.standards_dir` names that checkout. A team that already has a standards repo adds a `.werkmeister/` folder to it.

**Starting without one?** Create yours from the [organization repo template](https://github.com/jbbz-sandbox/werkmeister-org-template). It holds three starter standards, example config and setup steps. It is copied once: later changes to the template don't reach your repo, so new starter standards are announced in the release notes.

```text
acme-standards/                   overrides.standards_dir points here
  comments/STANDARD.md            coding standards, one folder each
  testing/STANDARD.md
  .werkmeister/
    services.yaml                 archetypes
    workflows/<type>/             work types
    skills/<name>/SKILL.md        skills that archetypes list
    projects.yaml                 project defaults: tracker, board, statuses
  CODEOWNERS                      who approves changes
```

Every part of `.werkmeister/` is optional. Keep at least one standard at the root, or `werkmeister standards check` fails. Clone the repo directly under your repos folder, because `werkmeister registry sync` finds archetypes only there. When the same name is defined in two places, [the order for each kind](configuration.md#werkmeisterconfigyaml-overridesstandards_dir) decides.

**What stays out of it:**

- **Per repo:** services, infrastructure, ports and release rules stay in that repo's own `.werkmeister/services.yaml`. They describe its code and change in the same pull request. A standard, archetype or work type that only one repo uses stays there too.
- **Per machine:** paths, `services.local.yaml`, your email and your default project stay in `~/.werkmeister/`.
- **Secrets never go in it.** Tokens and passwords go in `~/.werkmeister/secrets.env`. Werkmeister refuses a `projects.yaml` that holds an email or a secret-looking key, but it does not check the other files. Look for secrets when you review a change.

**Put archetypes in its `services.yaml`, not services.** A merge there reaches every machine at its next pull and sync. A service entry can run a command, mount folders from the host and ask for a stored secret by name. Werkmeister doesn't block a service there, so refuse one in review. Archetypes need the same care: their `test:` command runs in the PR gate, and their `stages:` text steers agents.

Change the repo only by pull request ([Standards governance](#standards-governance)).

## Team DORA metrics

**Status: works today**

Werkmeister writes a metrics event log on each machine, `~/.werkmeister/metrics/events-YYYY-MM.jsonl`. It holds `issue.start`, `stage.done`, `pr.open`, `pr.merged`, `release`, `gate.start` / `gate.end` and `ask` / `answer`. It also times each step: `gate.row` (each gate row's time and kind) and `test.run` (each turbo task's time, read from turbo's run summary, with test and failure counts). From CI come `ci.result` (each PR head's CI verdict and wall time) and `ci.job` (each CI job's time). A PR's own steps come from its GitHub timeline, at GitHub's times: `pr.ready`, `pr.draft`, `pr.review` and `pr.queue` (into or out of the merge queue), then `release.queue` when the Changesets version PR that ships it is queued. At close-out, `standard.load` records whether each session loaded each coding standard before the first edit it governs. The `metrics` MCP tool reports cycle time, lead time and waits by cause from the log. It also splits the flow columns into steps, each with its own p50/p90. Working splits by ICM stage, within one work type. PR open splits into draft, CI, awaiting review, approved and merge queue. Awaiting release splits into waiting for the batch and the batch itself. The Flow tab shows the same steps on a card's timeline and in the wait chart. `werkmeister metrics rebuild` backfills the log from record branches, GitHub and transcripts. `workspace.create` and `workspace.init` lines carry the run's `work_type`, so the `metrics` and `metrics-trends` tools (`work_type` filter) and the dashboard's Flow and Metrics tabs (work type selector) slice every number by it. `byWorkType` holds cycle and lead time, column p50/p90, waits and cost per type. A flow card is past p90 against its own type's column, or the pooled one while its type has fewer than 5 runs there. A run with no recorded type is `unknown`; `metrics rebuild` reads older runs' types from their record branch's `workspace.yml`. The Metrics tab's Quality group charts CI failures after a green gate, pushes after a PR opened, post-mortem problem rows per closed run and main-branch coverage per package; post-mortem counts for runs closed earlier appear after `werkmeister metrics rebuild`.

| Metric | Data Werkmeister records today | Gap |
|---|---|---|
| Deployment frequency | `release` events, each with its tag. Release tags of each repo that sets `ship: tag` and `release_tag` in its fragment | None. Each teammate's `release` events reach your report through `werkmeister metrics rebuild`, and the report counts distinct releases per week (`releases`) |
| Lead time for changes | The workspace's first Claude turn → `pr.merged` (the PR file's `merge_sha`) → `release`. The `metrics` report measures lead time from the first turn and cycle time from `issue.start`. `werkmeister pr status` finds the first release tag that contains the merge | The first commit isn't in the log. Read it from git if you want DORA's commit-to-release definition |
| Change failure rate | `gate.end` with a nonzero exit; Auto-fix commits on the PR; bugs filed from a workspace (their `Workspace:` field); abandoned workspaces (`closeout.md`); `postmortem.md` findings; `defect.escaped`, a Jira bug linked to a ticket after it shipped, logged by `werkmeister metrics rebuild` and charted per week and version in the Metrics tab | No single "failed change" event. Escaped defects count bugs, not failed releases, and need Jira |
| Time to restore | The bug ticket's creation date in the tracker → the `release` that ships its fix | The tracker side isn't in the event log. Join them by ticket key |

Three more numbers matter once agents do the work:

- **Tokens and cost per workspace:** `usage.json` on each record branch, and the `workspace-usage` MCP tool.
- **Autonomous vs interactive share:** the workspace's `autonomous` setting (`--autonomous` on `werkmeister workspace new`).
- **How often a run needed a person:** `ask` / `answer` pairs and the `person` wait in the `metrics` report.

**How the team view works.** At close-out, Werkmeister copies the run's own lines of the event log into `metrics.jsonl` and pushes it with the record branch, next to `usage.json`. `werkmeister metrics rebuild` reads every record branch in the workspace repo through a temporary clone, adds each teammate's closed runs to your log, and caches each branch's `usage.json` with the branch's git author email. The `metrics` report then covers the whole team: lead time and `releases` across everyone, and `usage.byPerson` (by git author email, with lead time), `usage.byProject` (the ticket key's prefix) and `usage.byModel`. What is shared is the run's events and `usage.json`, including its cost, under the author already on the branch. A run counts only once it is closed out, and a run closed out before this version adds no `metrics.jsonl`. Run `werkmeister metrics rebuild` before the report to bring in the latest close-outs.

## Onboarding a teammate

**Status: works today**

1. Install Werkmeister and run `werkmeister machine setup` ([Quick Start](quick-start.md)). In Claude Code, the `werkmeister:setup` skill walks through it.
2. Clone the team's repos under your repos folder. `werkmeister registry` picks up their fragments.
3. Clone the team's [organization repo](#the-organization-repo) directly under your repos folder and point `overrides.standards_dir` at it. Then run `werkmeister registry` to pick up its archetypes.
4. Point `overrides.workspace_repo` at the team's workspace repo, so your record branches land next to everyone else's. `werkmeister machine setup` lists the workspace repos your login and orgs already have, so you can pick it there. When an owner has none, it offers to create a private `werkmeister-workspace` and asks before creating it.
5. Run `werkmeister project add`. It offers the projects your team shares in the organization repo's `.werkmeister/projects.yaml` and asks only for what is missing: on Jira, your email and an API token ([Shared projects](configuration.md#shared-projects)). If your team shares none, it asks for the whole project ([Issue trackers](issue-trackers.md)).
6. Create a first workspace for a small ticket and take it through every stage ([Use it](tasks/index.md)).

## Ownership and handoff

**Status: partial ([SW-1105](https://jory-group.atlassian.net/browse/SW-1105))**

A workspace belongs to the machine that created it. Anyone can read a run from its record branch once it is pushed: the stage outputs, the PR files and the post-mortem. Code branches are pushed at close-out and when a PR opens.

What doesn't work yet: there is no owner field, and no command that resumes someone else's workspace on another machine. Untracked files and branchless commits saved at close-out go to `handoff/<workspace>/<repo>.tgz` or `.patch` in the local Werkmeister home, out of a teammate's reach. [SW-1105](https://jory-group.atlassian.net/browse/SW-1105) plans both. To hand work over today, push the code branch and the record branch, and the teammate starts a new workspace from the ticket.

## Review

**Status: works today**

Werkmeister's checks come before normal code review and don't replace it:

- **Stage checks:** each ICM stage ends with a human check. Only the person running the workspace approves it, by flipping the output file's status or replying in chat ([ICM workflows](icm-workflows.md)).
- **PR file approval:** the PR's title and body sit in a PR file that the person sets to `approved` before `werkmeister pr open` ([PR files](workspace-lifecycle.md#pr-files)).
- **The gate:** `werkmeister pr open` runs lint, tests and the release check first, and refuses to open a PR that fails ([The gate](workspace-lifecycle.md#the-gate)).
- **Teammate review:** the opened PR is an ordinary pull request. Teammates review it and request changes as they would any other. Auto-fix answers failing checks and review comments in the session that opened it.

## Waves across people

**Status: planned ([SW-1106](https://jory-group.atlassian.net/browse/SW-1106))**

`next-wave` splits a wave by file overlap, but it only sees the workspaces in flight on your machine. Two people can each start a ticket that edits the same module and find out at rebase time. [SW-1106](https://jory-group.atlassian.net/browse/SW-1106) plans an overlap check against other people's in-flight work.

Until then, agree waves on the board: assign each ticket before starting it, and check the In Progress column for overlapping areas before running `next-wave`.

## Standards governance

**Status: works today**

Keep the standards in a git repo, so changes to them go through pull requests like code. The post-mortem makes its edit on a branch of the standards repo and opens the PR (by hand, as the postmortem skill says, until [SW-1516](https://jory-group.atlassian.net/browse/SW-1516)), never committing to the checkout's `main`. Add a `CODEOWNERS` file there to name who must approve. Every workspace reads the standards through pointers, so once teammates pull a merged change, their next workspace has it without anyone copying it.

## Security

**Status: works today**

- **Secrets stay on the machine.** Tokens and API keys go in `~/.werkmeister/secrets.env` and per-service env files ([Configuration](configuration.md)), never in a committed fragment or a record branch.
- **What the record branch holds:** stage outputs, PR files, logs, `postmortem.md`, `closeout.md`, `usage.json`, the issue copy (`.werkmeister/issue.md`), the brief and the generated settings. Anyone with access to the workspace repo can read these, including private ticket text, so keep secrets out of stage outputs and tickets. Claude Code transcripts stay on the machine.
- **What never gets committed:** a workspace's `.env*`, `compose.yml` and `compose.gate.yml`, its `.werkmeister` runtime files (session state, token), `services.local.yaml`, and everything under `~/.werkmeister/`.
- **Workspace permissions:** each workspace's `.claude/settings.json` pre-approves only the workspace's test commands and read-only git. Everything else asks. `--autonomous` adds the git and `werkmeister` commands a headless run needs to reach `werkmeister pr open`, scoped to its own feature, plus a deny list. Use it only on tickets you would trust to run unattended.
