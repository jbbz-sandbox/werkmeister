# sandbox-core

## 0.153.0

### Minor Changes

- 508b658: The werkmeister daemon now keeps the list of wave sessions waiting to start, so a wave goes on starting after the session that ran `/next-wave` closes or the daemon restarts. `werkmeister budget starts add <workspace>... [--cap <n>]` hands the workspaces over in start order, and `remove`, `pause`, `resume` and `clear` change the list. `werkmeister budget status` and the workspaces pane show each one with the reason it waits. New in the SDK: `sessionStarts`. `/next-wave` no longer uses `start-rest.sh`, which is removed.

## 0.152.1

## 0.152.0

### Patch Changes

- bb6923a: A relayed Claude session driven from remote control now shows each turn on its workspace card: "Working on a prompt" when the message arrives and "Finished its turn" when it is over, instead of staying on "Writing a reply". Approving a permission remotely clears "Needs you", and loading an old session no longer shows its history as new activity.
- 9c632f2: Follow-up messages in a Claude PR-reconcile chat now keep the first turn's block on Bash, Edit and Write, whatever mode the chat last ran in, and Continue in Terminal opens the chat with the same limits. Every turn, the first one too, now also blocks NotebookEdit and starts none of your MCP servers, so you can't use your own MCP tools in these chats. The chat holds text written by the PR's author.
- 8f66199: Text in an issue can no longer make Claude call your own MCP tools while it refines an issue, fills in an issue form or fills in a new workspace from its issue: those calls now load no settings, plugins or MCP servers. A login or provider set in `~/.claude/settings.json` (`env`, `apiKeyHelper`) is therefore no longer used there.

## 0.151.0

### Minor Changes

- 0592e49: An autonomous ICM run on Claude Code now goes on in one new session just before the build stage: the stage before it ends its turn and werkmeister's Stop hook opens the next one, in the same tmux session on Linux. A run with human checks is always offered a new session there. Applies to workspaces created or re-initialised after this release.
- c9c23e0: `werkmeister standards check` now exits 1 when a relative link in a standard points at nothing or leaves its repo; before, it only warned. In `checkStandards`, the message moves from `warnings` to `errors`. If the check starts to fail for you, pull your standards repo or fix the links it names. It also reads links as GitHub does: URL-encoded targets and targets that start at the repo's root with `/` resolve, and a link after an odd backtick or a code block in a list is no longer missed. Generated `w9r-*` skills now read every relative link from the standard's own folder, and leave `#anchor` and `mailto:` links as they are.
- da2c9a9: A session that passes 60% of its context window is now warned once, mid-stage too, and `werkmeister workspace context` marks the running session.

### Patch Changes

- 7c3a2a9: PR rule 5 and the ICM fix stage now say to run the tests of each package that uses the changed code before a fix is pushed to an open PR.
- cea4054: The ICM review step's brief now asks about dependencies that are down, overlapping calls, the state files written and tests that could not fail, and covers a whole kind of finding after it shows up twice.
- d40a423: ICM stage contracts now say to commit the stage's output on the record branch before every stop for the person, and before asking them to run something.

## 0.150.0

### Minor Changes

- 133db32: `gatePrs` also returns each PR file's checks as data, in `gates`. The new type `GateCheck` describes one check.

### Patch Changes

- 03b2dbd: Token, turn and cost figures count each Claude Code response once. A response written to the transcript as several lines was counted once per line, so the new figures are lower than before and don't compare with older ones.

## 0.149.0

### Minor Changes

- c4c9832: `harness:` in `~/.werkmeister/config.yaml` picks the agent CLI for calls with no workspace: refining a prompt, filling the create form from an issue, `machine detect --assist` and PR reconcile. Claude Code stays the default. Codex can do all of them, and OpenCode all but PR reconcile. `machine setup` asks for it when Claude Code is not on PATH and another harness is. The Claude Agent SDK is now an optional dependency, so `npm install -g werkmeister --omit=optional` leaves it out. Values that `--assist` fills in are now marked `# inferred by --assist:` instead of `# inferred by Claude:` (SW-1539).
- 18b9769: Follow relayed agent sessions in VS Code's Agents window, read-only. Run `werkmeister daemon ahp-url` and paste the address it prints into "Sessions: Add WebSocket Host...". The window lists each session that runs through `werkmeister internal acp` in a workspace, with its branch and pull requests, and shows its conversation live. The address holds a token that only reads these conversations; `--new-token` replaces it. Restart an editor session that was already running, so that the end of its turns shows.

  Reading a workspace's pull requests now refuses a `pr-*.md` that is a pipe or is larger than 256 KB, which could hang the daemon. Like any other malformed PR file, it keeps its workspace at `working` until it is fixed.

- ad8ad51: `werkmeister workspace context` and the `context.md` and `context.json` written at close-out now show what each session's first turn is made of: memory, other tools, skills and plugins, Claude Code's own instructions and project files, with the largest items. The total is measured; the parts are estimates from text length, and "Not recorded" holds the rest. `--json` lists every skill, tool and instruction file. The section holds names and sizes only (SW-1747).

### Patch Changes

- 9b0273c: SW-1730: `werkmeister workspace init --config <file>` (or `WERKMEISTER_WORKSPACE_CONFIG`) no longer ignores `dev_links` and `env_vars` without a word. `dev_links` is saved to the workspace's `workspace.yml`, so it reaches `compose.yml` now and on every later run. `env_vars` stops the init before it writes anything, with a message that says where to put the values (`workspace new` has made the folder by then: fix the file, then run `werkmeister workspace init` in it): a secret in `~/.werkmeister/secrets.env`, a value that is not secret in the workspace's own `workspace.yml`, which is committed and pushed. If you set `WERKMEISTER_WORKSPACE_CONFIG` to a file with `env_vars`, move them before the next init.
- 2cc1984: SW-1731: werkmeister commits a workspace's record only when the workspace folder's `.git` is its own. If an agent or a container swapped it for another workspace's, or for a repo of its own, the record commit that `pr open`, `pr status`, `feature up`, `workspace init`, `machine migrate` and close-out make is not made, runs no git there, and says so. Before, such a commit could land on another workspace's branch, or run a command that repo's config named. Close-out deletes nothing in that case. A record commit and its push also leave submodules alone, so a command in a submodule's git config no longer runs. One gap is still open: a submodule added at the very moment of the commit can be missed (SW-1762). A record commit is refused when the record repo's `core.hooksPath` is a relative path (such as `.githooks` or Husky's `.husky/_`) or a folder in the workspace, since the workspace could then run its own hooks on your machine: set it to a full path outside the workspaces.
- 4113e3c: SW-1732: `werkmeister pr rebase` now regenerates files in a private folder under `~/.werkmeister` instead of one inside the workspace. At each commit it checks that this folder has not become a link to another folder, before the build and again before the commit. If it has, the rebase stops, the branch stays as it was, and the message names the link. Before, a link planted during one commit's build could send the next build, or the commit, into another repo.
- 643b985: SW-1733: `werkmeister pr thread` refuses a pull request that comes from a fork, also when the fork's branch has the same name as the workspace's own. `pr hold` already did. Before, it could reply to and resolve a review thread on someone else's pull request.
- 9463ef3: SW-1736: `werkmeister pr push` on a PR held by `pr hold`, and `werkmeister pr hold --done` after a plain `git push`, now wait, for up to 60 seconds, until GitHub shows the pushed commit on the PR, then mark it ready. Before, they could mark the PR ready first, and the automated review of the fix was skipped. When GitHub doesn't show the commit in time, the PR stays a draft and the command prints how to mark it ready. The PR rules now say that a skipped review on a PR that is no longer a draft has to be started again.
- 83ea7d1: SW-1738: rule 5 of the generated PR rules now tells the session to read the automated review's summary comment and the unresolved threads for its commit before it runs the gate. It also says that a green check whose summary reads "stopped before it finished" is not a review. Before, a finding that was only in the summary could go unread.
- 055c458: SW-1745: the review message from `werkmeister pr watch`, and `werkmeister pr hold` itself, now name the step that fits the change: for a new commit, `git push` and then `werkmeister pr hold <repo> --done`; for a rewrite (an amend, a fold, a rebase), `werkmeister pr push`. Before, they named `pr push` first, which refuses a new commit.
- 20b6ce3: SW-1746: when a check fails while other jobs of its run are still going, `werkmeister pr watch` now reads that job's own log, so the message shows the failure instead of only a link. The excerpt names the failed tests first and leaves out passing tests that have "fail" or "error" in their names.
- baec914: SW-1751: when a repo has git's `extensions.worktreeConfig` option on, `werkmeister pr hold`, `pr push`, `pr thread`, `pr autosquash` and `pr rebase` still refuse, and now say how to turn it off and what to check first. They no longer say that the folder is not one of the workspace's worktrees, which was not the problem. `werkmeister pr gate` and `pr open` warn about the option before a pull request needs one of these commands; the gate still passes.

## 0.148.0

## 0.147.0

## 0.146.0

### Minor Changes

- e309420: SW-1644: `werkmeister internal acp` now sends the daemon the conversation of a session inside a workspace, not only a status line: prompts, replies, tool call titles and states, and permission requests with their options. File contents, tool input and tool output are not sent. The daemon keeps it in memory only, up to 512 kB per session and 32 MB in all, and serves it on `GET /api/acp/conversation`, so a client that joins late sees the conversation so far. A workspace token reads only its own workspace. To turn it off, set `acp_conversation: false` in `~/.werkmeister/config.yaml`. The VS Code cards are unchanged. The daemon also no longer quotes a request body that is not valid JSON in its log or its reply.

## 0.145.1

### Patch Changes

- decf461: SW-1712: a proxy refresh while Docker isn't answering no longer writes a Caddyfile and `features.json` with no workspace routes, which took every workspace's URL down. `feature up`, `feature down`, `feature drop`, `infra up`, `machine clean --all` and `infra proxy-reload` now leave both files as they were, say the routes were not refreshed, and name `werkmeister infra proxy-reload`. `infra proxy-reload` exits 1 when it could not refresh the routes or Caddy rejected the config; it exited 0 before.
- a2c0677: SW-1722: `werkmeister machine migrate` reports a pre-rename `config.yaml` that isn't valid YAML by its path, line and column, and changes nothing. It no longer prints the bad line, or a parser warning about a value that starts with `!`: either can hold a secret.
- 4097bf7: SW-1726: a session that is fixing an open PR on hold (`werkmeister pr hold`) counts toward `budget.sessions` until `pr push` or `pr hold --done` lifts the hold. Before, `werkmeister budget status`, `budget fits`, the SDK's `sessionsFull` and `/next-wave`'s launcher left it out, so one session more than the limit could start for each such PR.

## 0.145.0

### Minor Changes

- c0d9779: SW-1314: `werkmeister infra connect --dry-run` prints the environment and mounts each shared container would get, with secret values masked, and starts or changes nothing. `internal branch-cli infra connect --dry-run` does the same from a workspace's own build, so a branch's change to `shared-infra.yml` can be checked before it merges. `branch-cli` still refuses a plain `infra connect`. `werkmeister-core/compose_infra` exports `renderSharedInfra`. A `config.yaml` that isn't valid YAML is now reported without quoting its text, which can hold a secret, and with the line and column where the parser gives them.

## 0.144.0

### Minor Changes

- 18ab78d: ICM workspaces get the standards gate: the first edit to a file a standard governs is denied once per session, with that standard's full text in the deny, and the retry goes through. The first deny also carries the universal standards. A repo's opt-outs are respected, and a subagent is gated apart from the main session. Compact and clear reset it. The generated build stages no longer ask to restate a rule beside each edit, and read only the standards for any code edit up front: the gate brings the others. New workspaces have it from `workspace init`, existing ones from the next `feature up`. `.werkmeister/standards.json` is now git-ignored in every workspace. `removeWorkspaceHooks` is gone from `werkmeister-core/hooks_gen`.
- 8400008: SW-1683: close-out records which coding standards each Claude Code session loaded. The metrics event log gets one `standard.load` per session and active standard: loaded before the first edit it governs, after it or never, and how many edits came after a compaction with no new load. The `metrics` report's new `standards` field counts them per standard and per context strategy (`icm`, `jit`). Workspaces closed before this version are not backfilled. The SDK gains `StandardLoadCounts`.

### Patch Changes

- abe7b42: `werkmeister standards check` warns about each relative link in a standard that points at nothing or leaves the repo, naming the file and the target. It does not fail the check. In a JIT workspace, a link such as `../comments/STANDARD.md` now becomes that standard's skill, and any other `../` link gets its real GitHub address.
- 690003c: `werkmeister standards check`, with or without `--tree`, also validates the shared `.werkmeister/projects.yaml` in the folder it checks. It exits 1 on an email, a `default` or a key that looks like a secret, which would make werkmeister ignore the whole file, so you can catch it before you merge.

## 0.143.0

### Minor Changes

- e2870f2: `budget.sessions` in `~/.werkmeister/config.yaml` sets the most sessions this machine runs at once in workspaces labelled `focus` (default 4, `0` for no limit). `/next-wave`'s launcher uses it when `--cap` isn't given, `werkmeister budget status` shows `Sessions: 3 of 4`, and `werkmeister budget fits` exits 75 at the limit (`--sessions <n>` checks against another number). ▶ Start work in the Workspaces pane and in VS Code warns when a start goes over it, and still starts. The SDK gains `sessionsFull`.

## 0.142.1

## 0.142.0

## 0.141.0

### Minor Changes

- 4ef770e: SW-1557: a Jira project in `config.yaml` can name a second one for known issues, `known_issues: KI`, so a problem seen once on each of two machines is recognised as a repeat. `werkmeister issue search` then also searches that project, closed issues included, and `issue create --project KI` files there without a component, rank or group. The post-mortem and triage skills use it in place of new rows in `KNOWN-ISSUES.md`; rows already in that file are still searched and triaged. Without the setting the skills use the file as before.

  An autonomous workspace may file in its own project's known-issues project too, and its `issue create` is now refused when the issue would land on another Jira site than its own project's.

## 0.140.0

### Minor Changes

- 8a37449: `werkmeister metrics rebuild` now reads your Jira project's bugs and logs each one linked ("relates to" or "is caused by") to a ticket after that ticket shipped. The Metrics tab charts these escaped defects per week and werkmeister version, and the `metrics-trends` tool returns them as `escapedDefects`.
- 3fd8fed: The metrics log now records each pull request's own steps at GitHub's times: ready or draft, reviews, in and out of the merge queue, and when the release batch that shipped it was queued. The `metrics` report and the Flow tab split Working by ICM stage, PR open by step and Awaiting release by batch, each with its own p50 and p90. `werkmeister metrics rebuild` fills in earlier pull requests.

### Patch Changes

- eee63a2: SW-1598: `werkmeister registry sync` warns when the repo `overrides.standards_dir` names has a `.werkmeister/services.yaml` that it did not read, because the checkout is not directly under your repos folder. Before, its archetypes were missing without a word. The docs now describe that repo, the organization repo: its layout, what belongs in it, and which definition wins for each kind.
- ecc1238: next-wave's launcher no longer counts a session toward `--cap` once every PR its workspace needs is open (not a draft) or merged (SW-1651). A finished session that only waits for review used to keep its slot until the merge, so queued workspaces didn't start. A workspace with a draft PR, a PR closed without merging or being replaced, or a PR still to open (an unpublished standards edit, or, while another PR is open, a repo with no PR file) keeps its slot; `werkmeister pr adopt --no-pr` says a repo needs no PR, and the `waiting:` line says how many sessions it leaves out, open and merged. `werkmeister pr adopt` of a GitHub draft, and `werkmeister pr open` on a branch that already has one, now write a `hold:` in the PR file, so that draft keeps its slot too; empty it once the PR is ready.
- 42d0e39: ICM stage contracts: the pre-approved command step also applies when a stage adds a command, subcommand or action (SW-1658). It now has the spec name the existing allow rule that already matches the new command, or say that none does, after checking `AUTONOMOUS_RULES` and the other pre-approved lists.
- f56501f: ICM feature and refactor contracts: each part of an acceptance criterion is mapped to a named test, not only a test file, and the build stage checks each mapped part against that test's assertions before the review and the gate (SW-1659). A missing assertion used to show only in the PR file, after the full gate had passed.
- 3df0fbd: `werkmeister pr gate --tests` warns before the tests when a branch that is not pushed yet is behind its base, with the number of commits and the rebase to run (SW-1660). `pr open` rebases such a branch, when that applies cleanly, and runs the tests again, so the full gate used to run twice with nothing said. The gate still passes or fails on its rows alone, and a failed fetch doesn't stop it. The ICM gate step now says to bring such a branch up to date first.
- 57e218e: ICM review step: what to do with Must fix, Should fix and Nice to have findings is now a three-line list at the end of the step (SW-1662). "Leave Nice to have findings as they are" sat in the middle of a long paragraph, and three runs fixed them anyway. The list also settles false wording in the change's own docs, comments, help text or release entry: it is reworded even when the review grades it Nice to have.

## 0.139.0

### Minor Changes

- 492e60c: New command `werkmeister workspace context` prints how full each session's context window got and when it compacted, before close-out and without writing a file; `--json` prints JSON. The `postmortem` skill reads it and proposes a problem row for each session that compacted or passed 80% of its window (SW-1090).
- 4a1582a: `werkmeister standards check` now warns when the configured standards folder's git checkout has uncommitted changes, or commits that are not on origin, since changes to the standards go by PR (SW-1515). The check still passes, compares with what was last fetched, and fetches nothing. `checkStandards()` returns the same messages in `warnings`.
- 66d4116: Changes to the standards now go by PR (SW-1516). `werkmeister standards edit` opens a worktree of the standards repo inside the workspace and prints the folder to edit; `werkmeister standards pr --title "<title>"` commits it, opens the PR and removes the worktree. `werkmeister notes graduate`, the graduation prompt in `werkmeister feature down` and the `notes` MCP tool open a draft PR instead of writing into the standards checkout, and the PR becomes ready once its `TODO(graduate)` placeholders are filled in. The note counts as graduated once that PR is merged. A standards folder with no git `origin` is still written in place. An autonomous workspace pre-approves only `standards check` and `standards match`, so `edit` and `pr` ask; there, `--tree` and `--repo` must name a folder inside the workspace. Closing out or removing a workspace refuses while its standards edit is not published. The SDK gains `graduateNoteByPr`; `graduateNote` is unchanged.
- 6d7e0a7: SW-1597: a team can share its projects in one file, `.werkmeister/projects.yaml` in the repo `overrides.standards_dir` points at: tracker, site, key, org, repos, board, `issue_statuses` and `group_cap`. Your own `config.yaml` then needs only your email, and any field you set there wins. `werkmeister project add` offers the shared projects and asks only for what is missing. The shared file is refused, with the key named, when it holds an email, `default` or a secret-looking key. With no `projects.yaml`, nothing changes.
- ab9fc88: SW-1631 The built-in archetypes ask for more coding standards: `security`, `typescript` and `migrations` on `node-service`; `security`, `typescript` and `cli` on `node-tool`; `security` and `typescript` on `mcp-client`; `typescript` on `node-web` and `react-19`. To get them, update your standards checkout and run `werkmeister registry sync`; an existing workspace changes at its next `werkmeister workspace init`. A repo opts out by name with `standards_remove` in its fragment. When your standards tree lacks a standard that werkmeister's own defaults name, `werkmeister standards check` now warns instead of failing. A name in `standards_remove` still fails the check on a machine whose tree lacks that standard.

### Patch Changes

- 961c5ac: The bugfix workflow's `repro.md` now carries an `## Acceptance evidence` list: for each acceptance criterion, the test kind, command and file it asks for. The fix stage, which doesn't read `BRIEF.md`, produces each item, and the exercise stage reads the list (SW-1243).
- 313423b: The bugfix workflow's reproduce stage now names the repo's own `.werkmeister/services.yaml`, its `validate:` text included, among the places to search for text that restates the changed rule (SW-1413).
- 54dd6a2: The bugfix workflow's reproduce stage now has a fix that unsets, drops or overrides an env var or flag list every place that reads it and what each one guards, and say how the change reaches each guard before the fix is decided (SW-1414).
- cd4e945: Every generated stage contract now says that `git -c …` is denied (in an interactive workspace it asks) and that plain `git -C <worktree> …` is the way to run git (SW-1567).
- a8b1afe: The bugfix workflow's reproduce stage now says to run the command an issue names and record its failure, with a unit test in addition to it, never instead of it (SW-1583). When the command can't run, `repro.md` says why.
- 8df0d56: The feature workflow's spec stage now runs every code sample in user-facing text before the spec is approved, once with every optional value given and once with each left out, and names the command and its result in `spec.md` (SW-1634).
- ef4e4f2: When a change rewords text a program prints or a value it exports, the stage contracts now say to search the tests for the old text and for readers of that value before the gate run (SW-1650). The rule it sharpens was only in the bugfix workflow's fix stage; the feature and refactor implement stages and the w9r-extension build stage now carry it too.
- 1044f94: The feature workflow's research stage now checks a recommended timeout, poll interval or wait cap against every bound it races, and writes the worst-case sum beside the recommendation in `decisions.md` (SW-967).

## 0.138.0

### Minor Changes

- c665b92: SW-1626: `pr gate --detach` and `pr open --detach` wait for room in the budget up to 4 hours in all, not 30 minutes. Beside containers a person had up, a start still waits 30 minutes. A detached run that gives up says so, naming the rows it did not test, in its log and to the workspace's open session. Any gate that ends `retry later` now keeps the lint and test rows that passed, in `.werkmeister/logs/gate-rows-<worktree>.json`: the next run on the same files, base and commands starts with the others. Without `--tests` it still tests the workspace's api and web services, whose baseline rows need them up. In the SDK, `defaultDeps({ detached: true })` waits as long.

### Patch Changes

- 37cde60: `werkmeister budget status` no longer says "docker unavailable" while Docker works, and a start no longer skips its budget check then (SW-1617). Two causes. The read asked the docker CLI for `NanoCpus`, a name it doesn't know (its own is `NanoCPUs`), so it fell back to the engine's raw reply, and on an engine that leaves out `MemoryReservation` (kiri) every read failed while a feature ran. And a container removed between `docker ps` and `docker inspect` threw away the features still running. Any other failed read still counts as unreadable. On such an engine the budget check, preemption and the idle reaper now see what runs, so a start can wait for room and an idle feature is stopped.
- 5a8b0b9: next-wave's launcher no longer counts a merged workspace's session toward `--cap` (SW-1623). That session stays open until the release, and the release waits for the whole wave, so once merged sessions filled every slot nothing queued could start. `start-rest.sh` now leaves out a workspace whose PRs have all merged, or that was abandoned or closed out, on each poll, and its `waiting:` line says how many: `waiting: 4 wave sessions running (cap 4, 2 merged not counted)`. `werkmeister internal session-live` prints a second line, `wave-ended <state>`, for such a workspace; its exit codes are unchanged. Core exports `waveEnded`.
- a7205ef: SW-1633: a PR file's `base:` that starts with `-` can no longer reach `git fetch` as an option. `base: "--upload-pack=<program>"` made `pr gate`, `pr new` and `pr watch` run that program. The base row now fails and nothing runs.
- a932306: SW-1640: `pr gate` and `pr open` finish when the services they start don't fit the budget together. The gate runs what fits, then stops the containers it started and starts the next service, so each row gets its turn. Before, it waited 30 minutes for room its own containers held and ended `retry later`, the same way every time. A service that can't fit beside containers that were already up fails at once, with what it needs, what the feature holds, the budget and the ways out; `feature up --service` says the same.
- 33cbc55: SW-1649: the rebase steps the gate's base row and `pr rebase` print now say what to do with a generated file, as `pr watch`'s conflict message did. All three also say that a file marked `merge=union` is never named as a conflict, and how to check it at each stop.

## 0.137.1

### Patch Changes

- 0116178: SW-1055: `health_endpoint: mysql` checks a MySQL or MariaDB server by its handshake, as `postgres` and `redis` already do, in the compose healthcheck, the k8s forward probes and the gate's baseline row. It works on `extra_services` sidecars too, and `machine detect` proposes it for `mysql` and `mariadb` images. Outside the compose healthcheck the probe ends with a login for user `w9r` that the server refuses, because hanging up instead can make a server block the host. A sidecar now has 60 seconds to start before failed checks count, up from 5: a cold `mysql:8` needs up to 41.
- ec01c8d: SW-1310: `pr gate --tests` now checks that the branch can be pushed, with the same `git push --dry-run` and message as `pr gate`. Missing access shows in the implement stage instead of first at `pr open`. A failed check makes the gate red, but lint and the tests still run and their pass is kept.
- 1307fd6: SW-1444: a PR from a worktree of the standards tree (`overrides.standards_dir`) no longer needs `skip_tests`. `pr gate` and `pr open` treat its files as docs and pass the tests row. Other repos with no services still fail until they get a registry entry or a reason.
- 4849575: SW-1545: a release that lands between `pr gate --tests` and `pr open` no longer reruns the tests. When the base moved only by a changesets version commit, and rebasing changed nothing else in the branch's files, `pr open` reuses the recorded pass and says so. Any other base move still reruns them.
- 897f5ab: SW-1610: `pr open` reuses a passing `pr gate --tests` run on uncommitted files once those same files are committed. The recorded pass is now keyed on the content the gate tested, not on the commit. A changed file, a moved base or a changed test command still reruns the tests, and a gate whose files change while it runs records nothing. The first `pr open` after upgrading runs the tests once more, since older records don't hold the content.

## 0.137.0

### Minor Changes

- 88c6433: A repo can let agents inspect its running React app. List the new built-in MCP server `chrome-devtools-react` in an archetype of the repo's own, and load `react-devtools-cdt-mcp` in the app in development only. It drives a temporary window of the browser set in `overrides.browser`. No built-in archetype turns it on, so existing workspaces don't change. Steps: `docs/registry-fragments.md`, "React DevTools for agents".
- 73911f3: The clone that holds workspace records is now named after its repo: `machine setup` clones `overrides.workspace_repo` to `<repos_root>/<its name>`, for example `werkmeister-workspace`. An existing `sandbox-workspace` clone stays in use where it is, so nothing to do on a machine that has one. If a folder of the new name is a clone of another repo, werkmeister says so and leaves it alone. How to move an old clone: `docs/configuration.md`, "overrides.workspace_repo". With no repo configured, the default is now `<you>/werkmeister-workspace`. In the SDK, `WORKSPACE_ROOT_REPO` is gone; `recordCheckout` gives the clone's path.
- 9674f80: `werkmeister issue create` now places the ticket it files on Jira: it sets the component, ranks it on the project's board and adds it to a matching open group, or says why not. New flags: `--component`, `--blocks`, `--blocked-by` and `--no-group`. A body that says "Depends on KEY" is refused before filing unless `--blocked-by KEY` is passed. `/next-wave` checks the tickets created since the last triage and asks once about any that still need a place. In the SDK, `linkIssue` takes a link kind, `updateIssue` takes a `component`, and the Jira tracker gains `listOpen` and `rankIssue`.

## 0.136.0

### Minor Changes

- 0e46229: SW-937: a repo chooses its coding standards in its `.werkmeister/services.yaml`. `repo.standards` replaces the default (`universal:`) set, with `[]` for none, and `repo.standards_remove` drops a standard by name, whether the default set, an archetype or the repo itself brings it in. `werkmeister standards check` reports a name in either key that no standard has, and `werkmeister machine detect` proposes the default set in a new fragment, marked as a guess.

  Nothing changes until you edit your fragment. After a change merges, run `werkmeister registry sync`; then run `werkmeister workspace init` in an existing workspace to update its standards table. See "Choosing standards" in `docs/registry-fragments.md`.

  Two fixes apply at once. `standards_override.remove` in `workspace.yml` now removes a `universal:` standard too, which it used to ignore. And after a compaction, a JIT workspace is reminded only of the standards active in it.

### Patch Changes

- 156aeeb: SW-1013: `with-fixture-workspace --jira --issue SW-595` takes a Jira key, resolved on the fixture's fake Jira.
- c3660f1: SW-1216: `with-fixture-workspace` takes `--then-anyway <args>`, a step that runs even after an earlier one failed. A run that uses it prints each step's exit code and exits with the last one's. `with-fixture-workspace --help` lists every fixture option.
- 08a1508: SW-1241: every `with-fixture-workspace` file option takes a file anywhere in the workspace, such as `.werkmeister/fixture/` or a stage's `output/`, except an `.env*`, a `.git` and the workspace token.
- 0e92327: SW-1391: `with-fixture-workspace --dirty <path>` leaves an uncommitted change in the fixture's code worktree, so the gate can be run on a dirty one.
- 1a851ca: SW-1420: `werkmeister pr watch` and `werkmeister pr status` now say when CI never started on a PR's head. GitHub can drop a push's event, and the PR then sits blocked with an empty check list. Once GitHub has no workflow run, check or status 5 minutes after the push, `pr watch` wakes the session with `CI never started on <head>` and the commands that push a new one (`pr rebase`, or an amend when main hasn't moved, then `pr push`), and `pr status` prints the same. If the new head gets no CI either, the session is told once to ask the person, not to push again. A PR that conflicts, or a repo with no workflow that runs on every PR to the base (a path filter counts as not every PR), gets no message.
- 5b2b0b9: SW-1445: `werkmeister standards check --tree <dir>` checks another standards tree in place of the configured one, such as a branch before it merges.
- abdf725: SW-1476: `with-fixture-workspace --config` takes `ingress.local_domain` and `ingress.remote_domain`, so generated hostnames can be checked under a machine's own domains.
- d4fb9e7: SW-1525: `with-fixture-workspace --config` takes `projects:`, so project mapping and defaults can be checked in the fixture; a Jira project there can only point at the fake Jira.
- a9f24ea: SW-859: `with-fixture-workspace --then-stop <feature>` takes a `--running` feature away between steps, so one command can show a queued feature starting once its holder stops.
- 8008412: SW-884: `with-fixture-workspace --issue-body`, `--issue-title` and `--issue-comments` give the fake gh's issue its text, and `--print` reads the workspace a `workspace new` step made, so create-from-issue can be checked end to end.

## 0.135.0

### Patch Changes

- 2682ac6: SW-1603: a session that ends no longer stops its workspace's containers while a PR gate runs there (`werkmeister pr gate`, or the gate in `pr open`), as a detached one does: the auto-stop took them down mid-row. Every stop werkmeister makes now leaves a record that names what asked for it, and the gate prints it for a row the stop broke: `feature stop`, Stop on a card, the `stop` tool, the session's auto-stop, `pr open`, a merged PR, `feature down`, removing a service or a worktree, `machine clean --all`, and a gate stopping what it started. Restart the host daemon after upgrading: an older one doesn't name the auto-stop.

## 0.134.1

## 0.134.0

### Minor Changes

- d319931: One wave can run on several machines. Set `next_wave: { machine: <name> }` in `~/.werkmeister/config.yaml`, and `werkmeister issue ready` and `/next-wave` leave out work labelled `wave-<other machine>`. `/triage` proposes a machine per group from `next_wave.machines` and writes the labels after you approve. `werkmeister machine config --check` validates the setting. With no setting, nothing is left out. This replaces a hand-written "Two-machine waves" section in the root `CLAUDE.md`.

  On Jira, `issue ready` now reads every ready issue instead of the first 100, and `listReady` returns each issue's `labels`.

### Patch Changes

- a59ba66: SW-1581: `werkmeister pr gate` and `pr open` say a test row was killed, probably out of memory, and exit 1 when its first run ends with exit 137 and its automatic retry fails because the container went down with no stop werkmeister recorded. They read `retry later (no capacity)` and exited 75, so people reran a row that needed more memory. Werkmeister now records a `feature stop`, a `feature restart` and the session's auto-stop, as it did its own stops, so a row one of those killed still asks for a rerun. The auto-stop goes through the host daemon, so restart the daemon after upgrading: an older one records nothing. A container stopped outside werkmeister (`docker stop`) after such a kill also reads as killed.
- 9dd4dd7: SW-1584: the generated bugfix `01_reproduce` contract asks, when the fix adds persisted state, what the state is keyed to. The agent walks the state through three sequences before it proposes the decision, and gives each one that applies a test: a second item while the first holder still runs, a second holder after the first has expired, and an item that never clears.
- 080b8e0: SW-1585: the generated stage contracts have the agent ask for checks only a person can run once, after the last review round's fixes are in and the agent's own checks pass. It asks earlier only when the result decides the design, and says so in the question. When a fix follows an answer, it asks again only for the checks that fix reaches.
- 55ed6d5: SW-1590: `werkmeister pr gate` and `pr open` try a service's baseline check once more when it times out, and its row says `retried once after timeout`. One slow answer from a page, on a busy host or after an idle spell, failed the whole gate. A check that times out twice still fails, and any other failure is not retried.

## 0.133.0

## 0.132.5

### Patch Changes

- ef71a0f: SW-1280: `with-fixture-workspace` takes `--workspace-field <key>=<value>` (repeatable), which sets one field of the fixture's workspace.yml, such as `issue_id=SW-595` or `autonomous=true`, without a file. It takes the same keys as `--workspace <file>` and wins over that file. `--workspace`, `--config` and `--running` now also accept a file under the workspace's own `stages/`, so evidence files no longer have to be copied into a code worktree. `issue start` in a fixture run no longer asks the real GitHub or npm whether the CLI is current.
- 98056dd: On Linux, `/next-wave`, `claude-resume`, `pr-reconcile` and the pane's Logs button open their session in a detached tmux session and say how to attach to it; before, they called macOS's `open` or `osascript` and failed. Without tmux they say to install it. `resumeClaudeInTerminal`, `launchPrReconcile` and `followLogsInTerminal` return that command as `attach`. On every system, `/next-wave` now reports a session still waiting at Claude Code's trust prompt as `needs a person`, not `started` (SW-1580).

## 0.132.4

### Patch Changes

- 31b6b60: SW-1529: A `werkmeister feature up --service` or `werkmeister pr gate` / `pr open` start that waits for capacity now says when the wait begins who holds the budget, what the start needs against what is free, and whether the Mac's load is the cause, beside the longest wait. `feature up --service` waits up to 20 minutes instead of 10 before it exits 75 and stays queued.
- 8c1f43d: The plugin's stop guard no longer asks about a `status: proposed` stage file while the session has background work running (a shell command, a subagent); it asks once that work ends, or once every running task has held it back for an hour. An item that waited is no longer skipped when a draft PR file was approved first. Its message now also says to leave a review the person parked as `proposed` and stop again (SW-1556).
- 58093df: SW-1561: `werkmeister budget status`, `feature up`, `pr gate` and `pr open` say within 5 seconds that Docker isn't answering instead of waiting silently. `budget status` then shows the rest of its output. The others keep trying for 2 minutes and carry on if Docker answers, else exit 75 and suggest restarting Docker.
- 75cb4bd: SW-1564: the generated review step says to run a review fix's new test before the fix, in the already-running container, or to write the test before starting the container. A container start can rebuild `dist/` with the fix in it, so the test then passes without having been seen to fail.
- a719a11: SW-1566: when a step handed to the person writes a log, the generated stage contracts have the agent ask only whether it finished, gave an error or was skipped, and read the result from the log. A missing log means it did not run.
- 70180e7: SW-1573: the generated issue-filing guide has a bug found only by reading code say "read from code, not run" in its problem statement, whatever headings the body uses, and name the command that would confirm it.
- 3b2694d: SW-1575: the generated review step has the results table added to `review.md` before the gate run that reads it. Read in order, it used to run the gate first, which failed with `has no PASS row`.

## 0.132.3

### Patch Changes

- f3607d8: SW-1574: the `group` row of `werkmeister pr gate` and `pr open` reads the commits of a worktree under `code/`. It looked beside `code/`, could not read them and passed with a warning, so a `group:` ticket with no commit, or an empty one, went unreported.
- 4e570cf: SW-1576: `werkmeister pr gate` and `pr open` say a test row was killed twice, probably out of memory, when its first run and its automatic retry both end with exit 137, and exit 1. When the row's container stopped with it, they read `retry later (no capacity)` and exited 75, so people reran a row that was killed again. A row whose container werkmeister itself stopped still asks for a rerun.

## 0.132.2

### Patch Changes

- f45442a: SW-1501: `with-temp-home --claude-token` keeps its token file outside the temporary HOME, and the commands Claude starts no longer inherit the file's path, so a probe's model isn't handed your OAuth token. Rerun `werkmeister workspace init` in a workspace to regenerate its script.
- b26ce42: SW-1510: a `with-fixture-workspace … --then pr watch` run reads clean: the fake `gh` answers `run list` and a PR's inline comments with none, so the "merge queue runs unread" and "inline review comments unread" lines are gone.
- 0339c7b: SW-1560: `werkmeister workspace init` writes `.werkmeister/bin/claude-probe` only in Claude Code workspaces. In a Codex, Cursor, OpenCode or generic MCP workspace, init and `werkmeister machine migrate` remove an old copy, and the generated rules say no permission probe exists for that harness instead of naming Claude's.

## 0.132.1

### Patch Changes

- 4495b54: SW-1549: `gitEnv()` drops an inherited `GIT_INDEX_FILE`, so a git call werkmeister makes under a git hook no longer stages into the caller's index.
- 0dc66d4: SW-1512: `werkmeister pr gate` reads PASS and FAIL cells only from table rows. A cell quoted in a bullet, inline code or a code fence no longer fails the gate, or passes it.
- eec8832: SW-1540: the `werkmeister pr gate` follow-ups check skips an `Alternative:` paragraph in a decided question, unless the answer says it chose the alternative.
- 2d57c01: SW-1550: the `werkmeister pr gate` follow-ups check also skips an options list headed `Other options:`, so a follow-up offered only in an unchosen option there no longer fails the gate.
- 974ed87: SW-1552: when `werkmeister pr gate` or `pr open` is stopped or killed, the test run it started in the container ends too, and `werkmeister budget status` no longer shows it as a run in flight.
- 977ca09: SW-1553: `werkmeister pr gate` skips, by name, a service it can't start for a missing secret when the workspace doesn't run it and no changed file maps to it (a root `turbo.json` change reaches every service). Any other failed start still fails the gate.
- 5d9e845: SW-1563: `werkmeister pr gate --detach` and `werkmeister pr open --detach` run outside the Claude Code session that starts them, so the run survives Claude Code stopping background jobs under low memory. The command follows the run's log and returns its exit code; the same command given again follows a run still going. The generated PR rules now use `--detach`.

## 0.132.0

## 0.131.2

### Patch Changes

- c37173b: `werkmeister pr rebase` that stops on a conflict now prints the git steps that finish the rebase by hand, as do `pr open`'s base row and `pr watch`'s conflict message. When the base is `main`, each git step matches a workspace allow rule, and none opens an editor, changes a commit's author or message, or moves another branch. Every workspace gets the exact rule `git commit -C REBASE_HEAD`; an interactive one also gets `git add` and the exact `git rebase --no-update-refs origin/main`, `git rebase --continue` and `git rebase --abort` in its own worktrees (`git -C <worktree>`). Interactive workspaces now also deny git's `--output` and `--no-index`, as autonomous ones do: `git diff --output` could write a file that a later allowed git command runs. A git command that only mentions one of them, such as in a commit message, is refused too. An existing workspace gets these rules at its next `werkmeister workspace init`. A failed `regenerate:` and a conflict under `--autosquash` now say what to fix instead of printing a rebase that does not help.

## 0.131.1

### Patch Changes

- 02631e7: A workspace card keeps its ICM stage bar, every segment done, once all stages are finished, including under "Ready to open PR", "Awaiting release" and "Ready to close out" (SW-1271).
- 4653bfd: After its own rebase, `werkmeister pr open` runs the repo's registry `regenerate:` when both sides changed a `linguist-generated` file, instead of failing the base row. With no diff it goes on to the tests; a diff is amended into the commit that last touched the file. It still stops and names the file for a lockfile, in a repo with no `regenerate:`, or when the command fails. `werkmeister pr gate` passes the base row in the cases `pr open` handles (SW-1279).

## 0.131.0

### Minor Changes

- a4c2d65: A repo's `.werkmeister/services.yaml` can declare its own archetypes under `archetypes:` (`standards`, `mcp_servers`, `test`, `validate`, `stages`, `caches`, `skills`), and any service can name one. A name a built-in or another repo already has fails `registry sync`, naming both owners. `registry sync` now also refuses an unknown field or a malformed value in an archetype, in `~/.werkmeister/services.local.yaml` too: if a sync that used to pass now fails there, fix the field it names. `pr gate` uses the archetypes on the PR's own branch for `test:` and re-tests the services whose archetype changed. An unattended `pr gate` now also refuses a changed `test:` for a service the branch renames or adds when it would run in a container with host access; run `werkmeister pr gate` in your own terminal for those. The `w9r-extension` workflow now covers new archetypes (SW-1168).
- 719c92b: `werkmeister machine setup` and `werkmeister machine migrate` write the workspaces root's `CLAUDE.md`: a generated block between `<!-- >>> werkmeister root >>> -->` markers holding the routing table, on-entry steps, each project's backlog order from `projects:`, the wave rules, "Offering choices" and "The one rule". It is refreshed on every run, and text outside the markers is never changed. A hand-written `CLAUDE.md` with no markers is changed only after a yes to setup's new "Root workspace" question (default no; `--yes`, `--check` and `migrate` never change it). A hand copy in the root's `.claude/skills` of a plugin skill is reported, never removed. New optional `projects.<name>.group_cap` sets the triage group size shown there. The `move-to-jira` skill now ships in the werkmeister plugin and takes its Jira credentials from `werkmeister project env` (SW-1227).

### Patch Changes

- 22f3091: `.werkmeister/bin/with-fixture-workspace` now works in a workspace with no werkmeister worktree: it runs the installed CLI there, so an app repo can prove its own ICM workflow or services.yaml fragment. File flags (`--workflow`, `--fragment`, `--services` and the rest) take a file in any of the workspace's worktrees; a path outside them is refused by name, and so is a relative path found in several worktrees, unless the running build's own worktree has it. `--exec-runs` still needs a werkmeister worktree. The script also finds a werkmeister worktree under `code/`. Run `werkmeister workspace init` to regenerate the script in an existing workspace.
- a269832: `with-fixture-workspace --released` seeds an open PR that is already merged into a tagged release, so `pr status` ships it and `workspace close` runs end to end. `--print` after a close-out now reads the pushed record branch instead of failing on the removed workspace.
- 1eb71a0: The feature workflow's generated 01_research contract now walks each supported platform, native Windows included, when a change is OS-specific or the ticket names one platform (SW-966).

## 0.130.2

### Patch Changes

- edd083d: `issue start`'s stale-CLI line now runs install-check's `check.sh` (`--pull` between waves; mid-wave a `git pull` and `--fix`, with no registry sync or daemon restart), and says when main moved again since your last pull. The generated step 0 asks what to do about a stale CLI as a choice instead of stopping with a sentence; the agent still never runs the fix.

## 0.130.1

### Patch Changes

- 9ee1c7b: `werkmeister machine config --check` compares each Jira project's `issue_statuses` with the statuses its workflow has (`GET /rest/api/2/project/<KEY>/statuses`) and its `board.ready` with the board's columns, and fails on each one Jira lacks, listing the ones it has and saying to set the point to one of them or to `null`. `werkmeister infra connect` and `werkmeister project add` print the same lines without failing. Without the site's API token, or when Jira can't be read, the check is skipped with a line saying so. A status move to a status the workflow lacks still only warns: `pr open` prints `not moved to "<status>": … has no transition` and opens the PR. New fixture option `--jira-statuses` sets the fake Jira's workflow (SW-926).

## 0.130.0

### Minor Changes

- fe4fcc7: New `harness: cursor` for Cursor / Grok Build: `workspace init --harness cursor` writes `.cursor/mcp.json` (the daemon and this workspace's token, git-ignored) and `.cursor/hooks.json` (session-start context, standards gate, PR guard, agent state, auto-stop), and Continue opens `grok`. Trust the folder once with `grok --trust`. The session transcript tools don't read Grok sessions yet (SW-1533).

### Patch Changes

- 82a8c4e: Experimental ACP relay: `werkmeister internal acp` runs an ACP agent (`claude-agent-acp` by default) for an ACP chat panel such as Zed or Multicoder, passes every message through untouched, and sends each step to the daemon. The daemon pushes it over `GET /api/acp/stream`, and a VS Code workspace card shows it live.

## 0.129.1

### Patch Changes

- a78066a: The agent harness interface is now a documented contract with a conformance suite, and no code outside `harness/` names a harness (SW-1465). In an OpenCode workspace, VS Code's Continue, New Session and Start work now open `opencode` instead of `claude`, and resuming a paused workspace sees an open OpenCode session instead of forking it. A generic `mcp` workspace now gets the same auto-mode check on resume as a Claude Code one (it uses Claude's session readers), so with no recorded auto-mode session "continue" waits for the session instead of going headless. docs-site has an "Adding a harness" page.

## 0.129.0

### Minor Changes

- f3b0650: New workspaces keep each repo's worktree in `code/<repo>`, ignored by one `/code/` rule, and get a `<workspace>.code-workspace` file that opens every repo in VS Code, Cursor or Windsurf. Workspaces created earlier keep their repos at the root; they get the `.code-workspace` file too on their next `workspace init`.

## 0.128.1

### Patch Changes

- a5f351b: The 04_propose Human check now says to ask each PR file's approval through the question tool in the turn the file is written, even while `werkmeister pr gate --tests` still runs. The plugin's stop guard blocks a turn that ends with a `pr-*.md` at `status: draft`, naming the file, also while a gate runs (SW-1240).
- 5ea6e69: `with-fixture-workspace --tty` passes a terminal's stdin to each step (it refuses a stdin that is not a terminal), and `--gh-files <path>[,<path>]...` sets the fake gh's PR `files`, so the fixture reaches SW-891's person path and SW-892's registry sync on merge (SW-959).

## 0.128.0

### Minor Changes

- 2b07a1d: SW-924: `werkmeister project add` (and `machine setup`'s add step) lists a Jira project's boards and the picked board's columns, so `board.id` and `board.ready` are picked from Jira, not looked up by hand. After the write, `project add` prints what `machine config --check` reports. A site the `JIRA_BASE_URL`/`JIRA_EMAIL`/`JIRA_API_TOKEN` variables point at no longer asks for a token.
- f9b4651: A project in config.yaml takes a `repos:` list of checkouts. A workspace created for those repos with no issue ref or `--project` now records that project instead of leaving it to the default; repos mapped to different projects fail the create, naming each repo's project. The wizard and the /workspaces pane's Create tab ask for the project after the repos and fill it in from the mapping (SW-925).

### Patch Changes

- b612e40: Workspace cards in the VS Code Workspaces view link each stage's output files under the stages bar, and a gate waiting on you shows in the needs-you colour (SW-1508).

## 0.127.3

### Patch Changes

- 7eaaaa0: SW-1498: the generated ICM review step records each review round in `output/review.md` as soon as that round's fixes land (a `## Round N` section, status `proposed`), keeps the `| criterion | result | evidence |` table for the final round, and tells a session that finds earlier rounds to build on them instead of rerunning the review.
- 226ad3a: `with-fixture-workspace --gh-mergeable <MERGEABLE|CONFLICTING|UNKNOWN>` and `--gh-head <sha|origin>` (in-process `ghMergeable`, `ghHead`) set what the fake gh's `pr view` reports; `origin` is the PR branch's head in the fixture's bare origin at each view. `--session` (`session`) gives the fixture workspace a Claude Code session under its temp HOME, so `pr open` records it and `pr watch` checks the PR, waking the session only through the failing claude stub. Together, `--worktrees --gate --session --gh-mergeable CONFLICTING --gh-head origin workspace init --no-build --then pr open --then pr watch --then pr push` runs `pr watch`'s conflict wake and `pr push`'s lease end to end. A bad `--gh-mergeable` or `--gh-head` value exits 2 (SW-922).

## 0.127.2

### Patch Changes

- 4eb4e94: SW-1499: the VS Code Workspaces view shows "Could not find the werkmeister CLI" only when the CLI really cannot be found (the new `CliNotFoundError`, thrown by `resolveSandboxBin()` and `sandboxRoot()`). A Docker failure now reads "Docker not responding", and any other refresh error reads "werkmeister refresh failed: `<first line>`".

## 0.127.1

### Patch Changes

- cdfd93a: The PR gate now runs the repo's `format:` command on the branch's changed files before its lint row, so a file edited after the last manual format run no longer fails lint and costs a full gate rerun (SW-1496). `pr gate --tests` names the files it rewrote and leaves them in the tree for the commit. `pr gate` and `pr open` fail the `format` row with that list and stop before lint and the tests, so the rewrite gets amended into the ticket's commit. A repo with no `format:` gets no format step, as before.
- 7e1bb14: SW-1477: `werkmeister feature up` rewrites `.werkmeister/werkmeister-context.md` when it no longer matches what it would generate now, so after `ingress.local_domain` (or the registry) changes the file names the hosts `feature up` serves, without `werkmeister workspace init`. An unchanged file is left alone.
- d031cd6: SW-1494: `with-temp-home --claude-token` now unsets the caller's `ZDOTDIR`, so a probe's Bash tool runs its login zsh on the temp HOME's dotfiles and not the real HOME's. `claude-probe --ab` no longer drops `ZDOTDIR` itself.
- c7620d1: SW-1497: when `CLAUDE_CODE_OAUTH_TOKEN` is empty, `with-temp-home --claude-token` now reads the token from the macOS Keychain item `claude-code-oauth-token` for `$USER`. It does this only from the person's own terminal, never inside a Claude session, and never prints the token. When neither has a token, the error now also names the item and the command that stores it. The host-script rule's real-claude hand-off is now one `sh <absolute path>` line, with the `pbpaste` lines kept as the fallback.

## 0.127.0

### Patch Changes

- fe5f217: SW-1488: a feature whose session waits on a person no longer holds its room against a gate's or `feature up --service`'s start until a person frees it. It no longer reads as a run in flight for 30 minutes after its gate ends: only a live gate (its `last-exec` beat in the last 2 minutes) or a pause keeps it, and a `docker exec` running in it keeps it until its question is 5 minutes old (`STARVE_MS`); then the start preempts it as an idle one. A start now fails `NO_CAPACITY` at once ("only a person can free the room") only when the holders that could make room are paused. `Lease` gains `paused`.
- e8611f8: SW-1490: a workspace in an interactive run keeps its containers between stage steps. A session mid-turn makes its feature busy for the scheduler whatever an ask left in another session record says, so preemption no longer stops it as waiting on a person. A person's own workspace (no `autonomous: true`) whose question is under 5 minutes old (`STARVE_MS`) ranks as a person's, so a quick answer mid-stage costs no restart. Past that it waits on a person, and a gate's start takes its room. An autonomous workspace's question gets no grace.

## 0.126.2

### Patch Changes

- 715155f: SW-1480: a `pr watch` headless wake of a person's workspace (no `autonomous: true`) no longer pre-approves `issue create --relates <issue>`; the rule now exists only where `unattendedCreateRefusal` checks it.
- 22240ca: SW-1483: `.werkmeister/bin/claude-probe` grades a permission check itself. A clean run prints `denials: 0`, not `denied: none`, so `^denied:` matches only a real denial. `--expect allowed|denied` prints PASS or FAIL and exits 1 on a mismatch or a probe error. `--ab <a.json> <b.json> <cases>` runs each `<expect-a> <expect-b> <command>` line under both settings files with stub `werkmeister` and `w9r` first on PATH, writes temp-HOME login dotfiles so a login shell keeps them first, refuses to run unless it does, and counts allowed only when the stub ran. A workspace gets the new copy when `werkmeister workspace init` next writes its scripts (generator: `packages/werkmeister-core/src/temp_home.ts`, `CLAUDE_PROBE_SCRIPT`).

## 0.126.1

### Patch Changes

- b6f2a18: `pr open` / `pr gate` / `feature up --service` (SW-1431): when a start that waited for capacity cannot bring back the containers the wait stopped, the error now names the service it waited to start. When some are still stopped, it lists them and says the cause is capacity, not the change, so a rerun retries. When all are running again but `docker compose up --wait` did not report them ready, it says so (not "still stopped: none") and asks to check their health with `werkmeister feature logs` before rerunning.
- d921605: `pr gate` / `pr open` (SW-1435): a row whose container Docker restarted (or something recreated) while it ran, so its `docker exec` ended with `No such exec instance`, now reads `<container> restarted while this row ran: … rerun werkmeister pr open` and the gate exits 75, as for a container stopped under a row (SW-998). It no longer lands as a failure of the change.
- d1d6ef6: `pr gate` / `pr open` (SW-1437): an approved `skip_tests.<svc>` now skips that service's test row and its baseline row whether its container is up or down. Before, a running container ran the skipped tests anyway, and a stopped one failed the baseline row, so a local `web`/`api` service could not get through either way. A branch-rewritten `test:` is still refused (SW-627).
- 5763e02: `pr gate` / `pr gate --tests` / `pr open` (SW-1459): a branch with an unfolded `fixup!`, `squash!` or `amend!` commit now fails a `fixups` row before lint and the tests, saying "unfolded fixup commits: run `werkmeister pr autosquash`…, then rerun the gate", instead of running every test row and then failing the revert check with advice to rebuild the commits. A failed revert row (`pr gate --revert-only` too) leads with the same line when such commits are present.
- 9a1b149: SW-1460: an autonomous workspace with no issue now gets a pre-approved `werkmeister issue create --project <KEY>:*` rule, so a headless run can file a follow-up without a permission prompt. `<KEY>` is the one project `issue create` accepts there: workspace.yml `project:`, else the default project, else the only one. If none of those resolves, there is no rule. The rule is generated only when the workspace's own workspace.yml is autonomous, never for a person's workspace that `pr watch` wakes. In an autonomous workspace, `issue create` now also refuses a `--body-file` under a dot-path (`.env.<service>`, which holds secrets, `.werkmeister/`, `.git/`; symlinks included), and a `--relates` key outside the workspace's own project. The autonomous deny list adds `Read(/.env.*)`, so a run can't copy those secrets into an issue some other way.

## 0.126.0

### Minor Changes

- c8453c6: SW-1458: workspace PRs no longer stall at a merge queue that requires every review thread resolved. `pr watch`'s review wake lists each unresolved thread with its id, and the new `werkmeister pr thread [repo] <thread>` replies to it and resolves it: `--fixed <sha>` (the commit must be on the PR head), `--declined "<reason>"`, or `--outdated "<note>"` (it first checks the commented line is gone at the PR head). `--ask "<question>"` leaves the thread open and shows it at `/check-in`. ICM workspaces pre-approve it. `pr status`, `pr open` on an already-open PR and the install-check skill's `queue-pr.sh` name `<n> unresolved review threads: <links>`, and `queue-pr.sh` refuses to queue until there are none. Resolving needs the `repo` scope on a classic `gh` token (`gh auth refresh -s repo`), or Pull requests: Read and write on a fine-grained one.

### Patch Changes

- 1817b08: ICM workflow stage files: a table, paragraph, sub-list or code fence under an Inputs, Process or Outputs item now stays in that item instead of being dropped without a warning, and a line above a section's first item fails the load with its file and line (SW-1468).
- b82e944: SW-1470: main-branch coverage from two repos that both have a package of the same name no longer keeps only one. `metrics rebuild` records each CI coverage row's GitHub repo, and the Metrics tab and `metrics-trends` key such a package as `<owner>/<repo>/<package>`, so each repo gets its own row and the coverage means count both. A name only one repo has keeps its plain key.

## 0.125.2

## 0.125.1

## 0.125.0

### Minor Changes

- b1b323a: New built-in ICM work type `w9r-extension` for declarative werkmeister extensions (a skill, an ICM workflow or a services.yaml fragment): design, build (proved through `with-fixture-workspace`), then the built-in propose stage. Pick it with `--work-type w9r-extension` or in the Create form (SW-1164).

## 0.124.5

### Patch Changes

- ce24235: SW-1424: when capacity frees and some of a workspace's containers are still stopped, the "Capacity freed" message no longer tells the session to start them as its next step. It still lists them, says `werkmeister pr gate` and `pr open` start what their tests need by themselves, and gives `werkmeister feature up --service <name>` as needed only before a manual test or exercise run. A session about to run `pr open` had waited over 10 minutes on capacity for a start the gate then made anyway.

## 0.124.4

### Patch Changes

- fa8f1a7: `werkmeister standards check` validates the standards of only the archetypes some service uses. An unused archetype that names a missing module prints a warning and no longer fails the check; the MCP `standards` tool returns it in a new `warnings` field (SW-1446).

## 0.124.3

### Patch Changes

- 21388bf: A `stages/*/output/pr-*.md` with no frontmatter, or with frontmatter that has none of `repo:`, `branch:` or `adopted:` (which `pr adopt --no-pr` writes), is no longer read as a PR file. Frontmatter that is unclosed or not valid YAML still fails loudly, as before. A helper such as `pr-<repo>-body.md`, a PR body written for a hand-opened PR, used to be read as a PR file for a repo that doesn't exist, or broke `pr status`, `pr open` and `pr adopt` with "PR file needs YAML frontmatter". It also hid the workspace's real PRs from `check-in`. Now `pr status`, `pr open`, `pr adopt` and `check-in` skip it with a warning, and `check-in` no longer lists it as a draft gate (SW-1440).
- 7604f93: The feature workflow's `02_spec` contract has a new step for a change to generated or user-facing text. Beside that text in `spec.md`, the spec cites the code line that defines each literal value (a cookie name, a flag, a path) and each condition the text states. A value copied from the ticket is checked there too (SW-1455).
- 7a4e070: An icm workspace now gets the `w9r-ponytail` and `w9r-ponytail-review` skills its stage contracts invoke: `werkmeister workspace init` writes them into `.claude/skills/`, `werkmeister skills check` names each missing or stale skill file and exits 1, and `werkmeister skills sync` writes them back. Before, icm init wrote no skills, so the contracts' `w9r-ponytail` steps failed with "Unknown skill" and `skills check` said nothing. Run `werkmeister skills sync` in an icm workspace created before this release (SW-1457).

## 0.124.2

### Patch Changes

- 3637f8b: When the Docker engine client fails to load or the daemon can't be reached, the MCP `status` tool now returns a tool error, `Can't reach the Docker engine: <cause>`, instead of a normal result with every workspace and the infra `unknown` (the error still carries the workspace rows, so the dashboard keeps who needs you); `werkmeister feature down --all-features` fails with the same message and exits 1 instead of printing "No active features to stop."; the `/workspaces` pane's infra chip and the dashboard name the cause. `getWorkspaceStatuses()` returns it as a new `engineError` field (null when Docker answered), and `werkmeister-core/docker` exports `readProjectContainers()`, which keeps the cause that `projectContainers()` drops (SW-1423).
- f89b0d7: Grouped-run stage contracts and PR rule 5 now say to fold a fixup that changes a `linguist-generated` file (a man page, the CLI reference, a snapshot) with `werkmeister pr rebase --autosquash <repo>`, which regenerates at each commit, instead of `werkmeister pr autosquash`, which refuses that fold (SW-1426).
- 27b7864: The fix, exercise, implement and refactor stage contracts now say to check `docker ps` and start the service's container with `werkmeister feature up --service <name>` before the first container test, in the same words as the propose stage, so a run whose container the idle reaper stopped during a human check doesn't fail its first `docker exec` (SW-1430).
- 4a2535a: The implement, exercise and refactor stage contracts now send person-run browser checks to the routed host, `https://<service>.<local domain>/`, with the workspace's `X-Feature` cookie (set by `open-feature` with an explicit `url:` or by the `/__werkmeister` selector), and allow the container's `localhost:<port>` only as a deviation recorded in `exercise.md` with its reason (SW-1438).

## 0.124.1

## 0.124.0

## 0.123.1

## 0.123.0

### Patch Changes

- e599dcd: `werkmeister pr push` now pushes a rewrite of the workspace's own PR branch that no conflict flagged: a CI fix folded into its ticket's commit, or a branch `pr rebase` moved onto a newer base. It leases on the PR head it reads itself and refuses unless the branch holds the same PR commits by subject, each kept or modified (none dropped or added), and the branch once held that head, so a session finishes its own auto-fix without a hand force-push. `pr autosquash` now folds a pushed branch too and names `pr push` next (SW-1062).
- b5ccf9a: `werkmeister issue ready` on a GitHub Projects board no longer lists an issue another workspace claimed. A claim adds the `status: in progress` label but leaves the card in the board's ready column, so `/next-wave` on a second machine made a second workspace for it. The board's cards now keep their labels, and the list leaves out those with the project's `in_progress` or `in_review` label, as it already did without a board (SW-1323).
- f98a7ab: Grouped PRs: the implement and propose stage contracts now say to run the repo's `Format:` command on a fixup's own files before committing it, so formatting stays in the commit that owns the lines. When `pr gate`'s revert-alone row fails only because a later commit reformatted a commit's lines (the conflict is whitespace only), it now says "formatting only" and names the two-fixup fix (SW-1355).
- 71e986d: SW-1399: runs file a follow-up ticket only when the problem cost real time (an extra gate run, a fixup, a person's time) or has happened before; one-off friction goes to the post-mortem's KNOWN-ISSUES. The issues guide types a filing by what happened: something that behaves wrong today is a bug.
- f42debb: ICM stage contracts: a hand-off puts each `!` or terminal command on its own line in the reply first, then asks for its result through the question tool; the question may repeat the command but never carries it alone, since a `!` line can't be run from the question dialog (SW-1407).

## 0.122.3

### Patch Changes

- 8239511: The generated `.werkmeister/bin/with-temp-home` now unsets the caller's werkmeister path overrides: `WERKMEISTER_CONFIG_FILE`, `_CACHE_FILE`, `_SERVICES_YAML`, `_PORTS_YAML`, `_MODEL_PRICING_YAML`, `_CERTS_DIR`, `_WORKSPACES_ROOT`, `_REPOS_ROOT` and `_WORKSPACE_CONFIG`. `configPath()` reads `WERKMEISTER_CONFIG_FILE` before HOME. So when a caller exported it (a test helper or a shell), a temp-HOME run used to resolve `~/.werkmeister` to the real one; the overrides `env.sh` exports had the same effect. Now the command's config and home are under its temp HOME. Existing workspaces get the new wrapper at their next `werkmeister machine migrate` or `workspace init` (SW-1364).
- 4738fd9: `with-temp-home --claude-token` with an empty token, run outside a Claude session, now says why: `CLAUDE_CODE_OAUTH_TOKEN` is empty in this process, and a zsh assignment without `export` does not reach it. It also gives the fix: check the copied token's length with `printf '%s' "$(pbpaste)" | wc -c`, then run `CLAUDE_CODE_OAUTH_TOKEN="$(pbpaste)" sh <script>` as one line. The host-script rule in the ICM stage contracts and `werkmeister-context.md` now gives the person those same two lines for a token probe, instead of a bare `sh <path>` with the token "exported" (SW-1392).
- 1d9c4a6: The ICM bugfix and incident exercise stage now says how to rerun a reproduce probe the fix stage moved to `stages/01_reproduce/output/` when it imports package dependencies: node can't resolve them there (`ERR_MODULE_NOT_FOUND`), so copy it back into the package folder it was written in, run it with the command `repro.md` recorded, then delete the copy (SW-1404).
- 274e20a: The ICM review step (feature and refactor implement, bugfix and incident exercise) now gives the review subagent a fallback when `ponytail:ponytail-review` is not installed: review `git diff` and the untracked files by hand, group findings as Must fix / Should fix / Nice to have, and say which route it took, which `review.md` records (SW-1416).
- 061dde0: The ICM bugfix and incident reproduce stage no longer conflicts with the run limits when the repo's `Format:` command needs a container that is not up: it leaves Format to the fix stage's format step, which runs once the container is up, and notes the deferral in `repro.md` (SW-1417).
- e9dff41: `werkmeister feature status` (and `infra status`) now prints `Can't reach the Docker engine: <cause>` and exits 1 when the Docker engine client fails to load, the socket is missing, or the daemon doesn't answer within 10 s. Before, it exited 0 and showed an empty state: infra "not running", "No active features" and the caches "not created". werkmeister-core exports the check as `assertEngine()` from `werkmeister-core/docker` (SW-1419).

## 0.122.2

### Patch Changes

- 6b99ecc: A headless turn that resumes an auto-mode session now also denies `<workspace>/.werkmeister/bin/with-temp-home --claude-token`. This matches the deny rules an autonomous workspace's settings already carry. Before, the resumed turn got only the base unattended deny list, so it could run a logged-in claude (SW-1299).

## 0.122.1

### Patch Changes

- 896faef: SW-1264: `pr gate` and `pr open` print a `still waiting …` or `still running …` line every minute while they wait on the capacity queue, Mac load or memory, or while a lint or test row runs, so a long wait no longer looks like a stall in a redirected log.
- 74d64c2: `werkmeister feature up --service` now checks `/etc/hosts` for every routed service compose starts, including dependencies of dependencies. Before, it checked only the service and its direct `depends_on`, so a missing hosts entry for `dep2` in `lib -> dep -> dep2` got no warning (SW-1315).
- 640dfee: Each test row in `werkmeister pr gate` now counts the test rows that other workspaces' gates are running before it starts. It waits up to 10 min while available memory, less their containers' compose memory limits and its own, would fall under `budget.free_memory`. If memory still doesn't free up, the row doesn't run and the gate exits 75.

  A running row holds its limit in `~/.werkmeister/gate-rows/` until it ends. A file left by a killed gate stops counting after 3 min.

  Before this, gates that started together each passed the start-time memory check, then ran their rows at the same time until Claude Code killed one for low memory (SW-1351).

- 355e3a1: On macOS, `werkmeister pr gate`'s test rows now wait for the Mac's own load. Before each test row, the gate waits up to 10 min while the Mac's 1-minute load is over `budget.host_load_mac`. If it's still over after that, the row doesn't run and the gate exits 75.

  The row's container was admitted before the Mac got busy, and the Docker VM's load inside it stayed around 4 while the Mac sat near 150, so timing tests failed.

  A red test row that ends with the Mac over that limit now ends with `failed under Mac load N (over L, budget.host_load_mac): rerun`, and the gate exits 75 whatever failed.

  A failed row's load line now gives the Mac's load and the Docker VM's side by side, each labelled. When the VM can't be read, it says so instead of showing the Mac's load as the VM's. A failed `with-temp-home` run inside a container now says `Docker VM load` (SW-1361).

- d771981: ICM stage contracts: when a decision rests on a hand-off (a `!` command, a host or browser check), the contract now says to ask that hand-off first, alone, in its own question-tool call with the exact command, and to ask the decisions that depend on it only after its result is in; other decisions may stay in one batch (SW-1371).
- f338141: ICM bugfix reproduce stage: when the fix bounds a hold, step 5 now also lists each caller the bound applies to with its longest legitimate hold and the source line that shows it, and checks the bound against the longest; a bound shorter than a real hold needs a refresh or a different bound (SW-1373).
- 0219ea8: ICM feature research step 1 now lists the tests that read a change indirectly: the snapshot tests of parsed options for a new or changed CLI flag, each test that mocks the whole module for a new export another package calls, and the tests that pin which stages carry a text added to a stage (SW-1380).
- 2b969e5: `werkmeister workspace close` and `abandon` now delete the workspace's `refs/werkmeister/wip/<workspace>/` snapshots that `pr gate` and `pr open` save in each source repo, in the same step that deletes its local branch, so `git gc` can reclaim their objects. Another workspace's snapshots stay, including one whose name starts with this workspace's (SW-1383).
- 96a0d72: `werkmeister machine config` and `machine setup` no longer rewrite a `config.yaml` that doesn't parse. Before, they read it as empty and wrote back only the settings they set, so paths, jira, ingress, projects and every other section were lost. Now `save()` refuses over a file it can't read or parse, or whose top level isn't a mapping, and the command exits 1 with `Could not read config.yaml, nothing changed: <reason>`. `machine setup` stops before its first question (SW-1386).
- 4fe3aa5: ICM bugfix fix stage, step 10: after editing a command's help text or docs, regenerate what the repo builds from them with its own docs command and run its docs check; before `pr gate --tests`, also run every test file that mocks or covers the touched command or module, not only the new test file (SW-1395).

## 0.122.0

## 0.121.0

### Minor Changes

- c868578: New `werkmeister issue assign <ref...> [--to me]` gives each issue to the person signed in (Jira and GitHub), leaves one someone else holds and reports it, and reads each assignee back instead of searching. `/next-wave` runs it on every lead and open group member before it creates the first workspace, and its wave table shows the assignee (SW-1304).
- 9cc8332: `werkmeister pr gate` and `pr open` now save each code worktree's uncommitted changes, untracked files included, to `refs/werkmeister/wip/<workspace>/<time>` in its source repo before any row runs, without touching the worktree or its index, and print the ref in a `snapshot` row; the last 5 per workspace are kept (SW-1350).

### Patch Changes

- ec4e604: `werkmeister machine config --check` now fails when `overrides.workspace_repo` is a repo `gh repo view` cannot see, when `<repos_root>/sandbox-workspace` is not cloned, or when its origin is another repo, each with the command that fixes it; `werkmeister machine setup` reports the same unseen repo (SW-1365).
- 961becb: `werkmeister pr rebase` (and `pr rebase --autosquash`) run the registry's `regenerate:` in a throwaway container, a `docker run --rm` of the service's image, instead of `docker exec` in the service container. The throwaway container mounts only the worktree at `/app` and the feature's own volumes (its `node_modules` and pnpm tools), and takes only `PATH` and `COREPACK_*` from the service's env. It has no Docker socket, no `~/.werkmeister`, and none of the pnpm store or turbo cache volumes that every workspace's container shares. The check that the service container's `/app` is this worktree stays, and so does `with-temp-home --clean-home` (SW-1368).
- 0879bb2: One live Claude session per workspace (SW-1369). The SessionStart hook records the session's `claude`/`codex` pid. A session that starts while another one in the workspace is alive is told which session holds it (and the question that session is waiting on, if any), and stays read-only (every tool except reads is denied) until the holder exits; then it carries on as the holder. A record whose pid has died is cleared at the next session start, so a crashed session blocks nothing. Headless turns (`claude -p`, `claude-send`) are never held.

  New `werkmeister internal session-live <dir>`: exits 0 and names the holder when the workspace has a live session, with or without `--remote-control`. next-wave's `start-rest.sh` uses it instead of `pgrep --remote-control`: it skips a workspace that already has a live session, counts such sessions toward `--cap`, and confirms a start by it.

- 45647b4: `werkmeister pr open` retries the workspace record-branch push once, 10 s later, when it fails the way GitHub's one-off SSH failures do (`Could not read from remote repository`, as the code push already retries, SW-410). When the retry fails too, the line says that close-out (`werkmeister workspace close`) pushes the record branch, so there is nothing to do now. The code PR still opens either way (SW-1377).

## 0.120.5

### Patch Changes

- e747c2c: The PR gate's stages check looks only at stage folders: a Finder `stages/.DS_Store` (or any other file or dot-entry under `stages/`) no longer fails it as `no output yet: .DS_Store` (SW-1347).

## 0.120.4

### Patch Changes

- 2ca1657: New `werkmeister pr rebase --autosquash [repo]`: folds each `fixup!` commit onto the merge-base as `pr autosquash` does, and runs the repo's registry `regenerate:` at each commit as `pr rebase` does, so a fixup to a generated file (a snapshot) no longer leaves a stale line-merged copy in each later commit. The pre-approved `pr autosquash` runs no branch code: when its fold changes a `linguist-generated` file and the repo has a `regenerate:`, it refuses, rewrites nothing, and names `pr rebase --autosquash`, which asks before each run (SW-1346).

  PR rule 5 names `pr rebase --autosquash` for a rebase over per-ticket commits that each change a generated file, before the hand recipe.

- dab3800: `werkmeister pr rebase` now runs the registry's `regenerate:` step under `with-temp-home --clean-home`, as the pr gate runs its tests: a regenerate step that writes a werkmeister home in its temporary HOME fails the rebase, which is aborted and leaves the branch as it was. The `pr rebase` help says what that guards and what it doesn't (the container still mounts the real `~/.werkmeister` and the Docker socket), and no longer says ICM workspaces pre-approve it: no mode does (SW-1358).
- 41ca1df: The two checks that a name is one of the workspace's own worktrees are one function now, carrying the checks of both. So `werkmeister pr push`, `pr autosquash` and `pr rebase` also refuse a worktree folder that is a symlink leading out of the workspace, and every `pr` step skips a PR file whose `worktree:` starts with a dot. `werkmeister issue ready` and `issue search` share one project lookup (SW-1359).

## 0.120.3

### Patch Changes

- 5e44542: `with-temp-home --claude-token` with no token inside a Claude session (`CLAUDECODE` set) now also says to run it from your own terminal with `CLAUDE_CODE_OAUTH_TOKEN` exported, not with `!`: a `!` command runs in the agent's session, which has no token. The host-script hand-off in the ICM implement and exercise stages and in `werkmeister-context.md` says the same (SW-1325).
- 24012b3: `with-fixture-workspace --jira` and `withFixtureWorkspace({ jira: true })` seed a Jira project scoped to `SW`, so a create with an `SW-N` key reaches the fake Jira instead of being refused as out of every project's scope (SW-1328).
- 750aa1c: `werkmeister pr gate --revert-only` runs only the gate's revert-alone row (git in a throwaway worktree, no lint, tests or containers). Grouped ICM runs now run it after each ticket commit, and research flags a ticket that renames or moves code across 10 or more files, to go last or alone.
- 6f986b7: `pr gate`'s test rows now run under a time limit: 1800 seconds by default, or a service's new registry `test_timeout:` (a whole number of seconds). When it runs out, the test command and every process it started are killed inside the container, and the row fails with `timed out after <N> s and was killed`, naming where the limit came from, with the log tail as for any red row. Before, only the host's `docker exec` was stopped after 30 minutes, with no reason given, and the test kept running in the container (SW-1338).
- 5ea4b69: `with-fixture-workspace --gate --services <file>` adds repo `app`'s `packages/lib: lib` mapping when the file leaves it out, so `lib`'s test row runs instead of `no service maps to packages/lib/index.js` (SW-1341).
- 56bb6c7: ICM stages that can decide a grant, and the JIT research skill, now list a proposed allow-rule command's reach (arguments, reads, writes, processes, later readers) and never pre-approve one that runs branch code or reaches the docker socket or the real `~/.werkmeister`.
- 26eb5ba: ICM feature research and spec: when a change moves or renames a file, `git grep` its old path and each moved name across the whole repo, tests included, and list every reader as a touch-point.
- 9c86f9f: A lock held on the host is no longer stolen by a werkmeister process in a container that shares `~/.werkmeister` (and the reverse). PIDs are per namespace, so a holder's PID looked dead from the other side. A lock file now records its holder's hostname beside the PID; a lock from another hostname is kept until it is 10 minutes old and only then taken as abandoned. This applies to every `sandboxLock` (slots, caddyfile, scheduler state) and the machine-log rotation (SW-1363).

## 0.120.2

### Patch Changes

- fe90666: Two processes on the same host that rotate the machine log at once (the daemon and a CLI run, say) no longer lose up to 10 MB of older log. A rotation over the cap now takes the `machine-log` lock (the same lock files as `sandboxLock`, through a new non-waiting `tryLockSync`) and re-checks the size inside it, so the one that loses the race leaves the other's fresh file alone instead of moving it onto `werkmeister.1.jsonl`. A lock file now appears with its holder's PID already in it, so a contender that reads it at that moment no longer takes it for corrupt and steals a live lock; this applies to every `sandboxLock` too. A process in a container still can't see a host holder's PID, so between the two the lock can still be stolen (SW-1335).
- faf5b5c: Finding a feature's workspace from its `.env` now reads the file through the shared `readEnvFile`, like every other `.env` reader, so a quoted or commented `FEATURE=` reads the same there as everywhere else (SW-1336).

## 0.120.1

### Patch Changes

- 9d2a42b: `workspace init` now reads every service through the branch's own `.werkmeister/services.yaml`, not only for its repo ownership check. A service a branch adds gets its restart line, its stage text, its standards, its `.mcp.json` archetype and its jit agents and skills before the branch merges, including when `workspace.yml` lists no `services:`. The allow rules still take service commands from the machine registry only (SW-845/854), so a branch can't pre-approve its own `test:`. `services.local.yaml` is always read from the werkmeister home (`~/.werkmeister`), as the docs say, even when `services_yaml` or `WERKMEISTER_SERVICES_YAML` moves `services.yaml`. A copy left beside a moved `services.yaml` is named once, with where to move it (SW-1272).
- c6b3933: A workspace's `.gitignore` now ignores `.werkmeister/pr-status.lock` and `.werkmeister/.gate/`, so a `pr status` or a jit standards-gate session no longer leaves the record branch dirty. An existing workspace picks the lines up on its next `feature up`. The `gate-runs-*` retry counters stay on the record: `pr open` commits them with the gate logs (SW-1273).
- 65f9a54: `issue start` no longer writes outside the workspace. Its CLI check reads origin's `main` with `git ls-remote` instead of fetching into the CLI's linked checkout. When origin's `main` is a commit that checkout hasn't fetched, it says "can't tell" with the fix, rather than guessing. Each worktree's sync fetches without `--prune`, so it no longer deletes the remote-tracking refs other workspaces on the same source clone read (SW-1281).
- 8bca3c9: `workspace new` fetches each code repo once per create, down from three times (create's preflight, init's preflight, worktree creation). That fetch, and the `remote set-head` behind an unset `origin/HEAD`, now time out after 300 s, and a credential prompt fails at once: either fails the create before anything is made, naming the repo. The fetch no longer prunes the shared clone's remote-tracking refs, which other workspaces read, and runs no auto gc. A plain `workspace init` that adds a repo also fetches it once (SW-1282).
- f6b1f81: New `werkmeister pr rebase [repo]`: rebases the workspace's own clean branch onto its local `origin/<base>`. When the branch changes a `linguist-generated` file, it runs the repo's new registry `regenerate:` command at each rebased commit, in that service's container, and amends the result in. Each commit then keeps a correct snapshot instead of a stale line-merged one. `regenerate:` is read from the machine registry only. It runs only in a container whose `/app` is this worktree. The conflict wake and PR rule 5 point to the command; no mode pre-approves it, since `regenerate:` runs the branch's own build (SW-1292).
- 3bdd38e: `issue view --attachments <dir>` can rerun into the same folder: an attachment an earlier run saved as `<id>-name` is reported as already saved and not downloaded again, where the third run used to fail with EEXIST. A failed attachment is reported and the others are still saved; the command exits 1 after the loop (SW-1296).
- 790ab4e: A grouped PR's member that was verified with no code change now ships no commit, since Rebase and merge drops an empty one. The ICM spec and propose contracts say to list it on a `verified, no change:` line in the PR body. The gate's group row accepts a member listed there and warns on any empty commit on the branch (SW-1297).
- 6bd27c9: A PR file's `worktree:` must name one of the workspace's own code worktrees: a plain folder name, directly in the workspace (after symlinks), holding a `.git`. Every `pr` step (gate, open, status, push, autosquash, close-out) leaves a PR file with any other value out, with a warning naming it, before running git; the workspace's other PRs carry on. So a hand-edited `worktree: ../<other workspace>/<repo>` no longer sends `pr status` or close-out's `push origin --delete` to another workspace's clone. Reading state (lifecycle cards, check-in, abandon) still lists such a file (SW-1300).
- 5072553: `workspace new` refuses before making anything when there is no `sandbox-workspace` clone under `repos_root`, naming the fix (`werkmeister machine setup`, or the `git clone`). It used to make a plain folder with only a warning, and that folder's record had no branch. On such a folder, `issue start` and `pr gate` now fail, and `pr open` says "no git repository" instead of "detached HEAD". `workspace close` keeps a folder like that whole in `~/.werkmeister/handoff/<name>/<name>-record.tgz` before deleting it. Before this, its stage outputs were lost (SW-1309).
- 9c6c850: New `werkmeister issue search <terms...>` lists a project's open issues matching the words (Jira `text ~`, GitHub issue search). The post-mortem skill runs it before filing, and comments on a matching open ticket or files with `--relates` to it, instead of filing a parallel ticket. When `pr status` moves an issue to Done, it searches its title. An open ticket that names the full path of a file the PR changed gets a comment saying part of it may have shipped. One naming only a file's basename, or matching only the words, is printed. A later `pr status` comments nothing again (SW-1312).

## 0.120.0

### Minor Changes

- 98a27c2: SW-403: `metrics-trends` rows carry quality metrics, each per bucket and per werkmeister version: `ci` (PR heads whose CI failed after the workspace's gate passed), `rework` (pushes after the PR opened, per merged PR), `postmortems` (post-mortem problem rows per closed run) and `coverage` (main-branch coverage per package). The dashboard Metrics tab shows them in a new Quality group. Post-mortem counts for runs closed earlier appear after `werkmeister metrics rebuild`.

### Patch Changes

- 3e386f4: The ICM bugfix reproduce (step 5) and fix contracts now say: when the change opens a socket, port, pipe or other local endpoint, the decision lists who can reach it (file mode or bind address, and whether a shared tmp, a container or another user can), the calls it serves as an allowlist, and how a caller authenticates or why it doesn't need to (SW-1307).
- bc852f1: The ICM review step (feature and refactor implement, bugfix exercise) now says: before applying a review fix that adds an exception to a refusal, deny rule or permission check, write a test that tries to use the exception as a bypass, and apply the fix only if that test shows the guarded action still does not run (SW-1311).
- d5a3871: The ICM feature research, bugfix reproduce and refactor scope contracts now say to grep tests and fixtures for the existing sentence before and after every insertion point, not only the changed text, since a test can pin the two as one string (SW-1330).
- bd395ea: A grouped ICM feature workspace's spec stage and a grouped refactor workspace's scope stage now carry the grouped touch-points line the bugfix and incident reproduce stages have: for each ticket, the files, functions and workflow steps it edits, and that no two tickets edit the same or adjacent lines (SW-1331).
- 4491f58: The generated `_shared/issues-report.md` now says, before filing or fixing a failure in code the change didn't touch, to run `git -C <worktree> fetch origin <base>` and `git log --oneline HEAD..origin/<base> -- <failing file>`, and to rebase and rerun first when a commit there touches the file (SW-1332).
- 19a6d45: The probe guidance in the ICM stage contracts and in `werkmeister-context.md` now says to put the with-temp-home guard first and load everything else after it with `await import()`, test helpers above all: static imports run before the guard, so a helper that re-points HOME when it loads tripped it (SW-1339).
- 637c9b8: In a grouped ICM bugfix workspace, the reproduce stage's step 2 now says to write each ticket's failing test in a test file of its own from the start, as the fix stage's grouped-PR rule requires (SW-1340).

## 0.119.3

### Patch Changes

- f27316d: `pr gate` matches a failed test by its line shape for every marker (node:test `✖ name`, vitest `× name` and `FAIL  file`, after turbo's `<pkg>:<task>: ` prefix), not by × or FAIL anywhere in the output. A passing test whose name holds × or FAIL no longer blocks the SW-744 retry of a row whose only error is vitest's worker RPC timeout, and the failing-test lines above a red row's tail leave such passes out. A turbo-prefixed `Test Files  N failed` summary beside that timeout now fails the row instead of retrying it (SW-1329).

## 0.119.2

### Patch Changes

- ff15ccb: SW-1042: `readSessions` no longer deletes a crashed session's file as it reads; `sweepStaleSessions` does, and workspace status runs it. Read-only callers (metrics, the hook path, idle checks) leave session files alone.
- 565fbc0: SW-1132: the CLI colours its output only on a terminal that shows colour (`NO_COLOR` turns it off there). Piped output, logs and agent transcripts get plain text unless `FORCE_COLOR` is set.
- ac3e3e7: SW-1175: the machine log checks its 10 MB cap every 1000 writes, not only at a process's first write, so a long-running daemon rotates it too. A process that finds the log already rotated by another one leaves the new file alone, and a rotation that loses that race no longer fails the write.
- 66fddf7: SW-1176: the ICM current-stage rule lives in one place, `icm_stage.ts`; the workspace card's stage and the metrics stage tag read it, so they can no longer disagree.
- 3709467: SW-1178: a command that fails with a coded error writes one error line to the log, with the error's stack, instead of two. The reporter's `error()` takes `{ tee: false }` for a caller that has already logged the error.
- d349c8f: SW-221: one `.env` reader, `readEnvFile` in `werkmeister-core/env_file`. The hand-rolled parsers in core, the CLI and the MCP server now read through it, so each unquotes a value `workspace init` quoted and reads a CRLF file the same way. `quoteEnvValue` and `unquoteEnvValue` move there too; `workspace_prompts` still exports them.
- 20586bc: SW-411: werkmeister-core has no import cycles left, so Biome's `noImportCycles` runs with no allow-list. The cycle through the Jira tracker and the Claude harness hooks (SW-188's "Cannot access 'jira' before initialization") is gone with the rest. The bare `werkmeister-core` entry is now `dist/index.js`, which exports the same names as before; `dist/sandbox.js` no longer re-exports the PR lifecycle or the check-in triage.

## 0.119.1

### Patch Changes

- 0de19f4: SW-1268: in a grouped bugfix workspace, the 01_reproduce contract asks the proposed fix to name each ticket's files, functions and workflow steps and to state that no two tickets edit the same or adjacent lines, so each commit reverts alone; where tickets must touch one line, each condition gets a step or file of its own.
- e77ce99: SW-1277: `werkmeister pr gate --tests` now runs the exercise.md and review.md table checks when those files exist, each as its own row, so a result cell that is not exactly `PASS` or `FAIL` (or a review.md with no PASS row) fails at the gate instead of first at `pr open`, after the PR file is approved. The other PR-file checks stay skipped, and the run still needs no PR file.
- a74f4f1: SW-1278: every ICM stage contract's Pre-approved list now says to edit code with Edit or Write, never a `perl -pi` or `sed -i` substitution, and to use sed only for a one-line literal edit of a non-code file.
- 08734a9: SW-1285: `werkmeister machine config --check` reports a credential still in plain text in config.yaml (`jira.api_token`, or a `github_ingest` key) as one problem row naming the keys, never their values: "credential in config.yaml (jira.api_token) — run `werkmeister machine config --write` to move it to secrets.env". Only `save()` moves them, so a machine that never reran `machine setup` or `machine config --write` after SW-945 or SW-759 kept them there silently.
- bf68c3b: SW-1287: `werkmeister skills check` now reports `template changed since init: <folder>` when a workspace's external workflow folder was removed after init, also when its stages no longer match the fallback template. `skills sync` still leaves those stages alone, and keeps `workflow.lock` so the report stays.
- 3de256b: SW-1288: for a background test, gate or `pr open` run, the generated PR rules (rule 3) and the ICM test steps now give the person a bare `tail -f <log>` for their own terminal and `! tail -n 50 <log>` for a quick look in the session, instead of a `! tail -f` that held the prompt and put the whole log into the session.
- 4ceaaa5: SW-1301: when a change adds or widens an input to a pre-approved command, the ICM research, reproduce, fix and implement contracts and the review brief now also ask, for a value that writes or edits a file, which later commands read that file and what its content can steer them to, and treat each as reachable.

## 0.119.0

### Minor Changes

- 072c809: SW-1320: creating a workspace (`werkmeister workspace new`, the create form, the MCP `create-workspace` tool, `/next-wave`) now moves its issue, and each `group:` member, to In Progress as the last step, with the comment `Workspace <name> created on <machine>.`, so a second machine's next wave no longer picks up the same ticket. A create that fails moves nothing. `werkmeister issue start` then leaves the status alone, and cycle time still starts there. `werkmeister issue ready` for a project without a board lists only issues not yet started: Jira `statusCategory = "To Do"`, GitHub open issues without the project's `in_progress` or `in_review` label; the `/next-wave` skill's no-projects query matches. `werkmeister workspace abandon --keep-open` on GitHub now removes the issue's `status:` labels, so the parked issue shows up in later waves. A GitHub Projects board still lists a claimed issue in its ready column until its card is moved (follow-up SW-1323).

## 0.118.1

### Patch Changes

- 98c842c: `with-fixture-workspace --engine` points the fixture's `DOCKER_HOST` at a fake Docker Engine that shows the feature's services running on slot 1 and takes `pause`/`unpause`, so `workspace init --no-build --then feature pause demo` gets past `Nothing to pause` to pause's hooks check; its calls print as `--- engine calls`. A `--workspace` file that sets `harness` is still refused, and the message now names `workspace init --harness <h>`, the way to get a non-claude fixture (SW-1290).

## 0.118.0

### Minor Changes

- 62f7bab: SW-1221: a new `ci.job` metrics event. When `pr status` or `pr watch` logs a PR head's `ci.result`, it also logs one `ci.job` per GitHub Actions job of that head, with the Actions `run` id, the `job` name, `duration_ms` from the job's start to its end, and `result` ok or error. The times come from the PR's check list the pass already reads, so no extra `gh` call is made. The event is described in the events schema.
- aff361e: SW-1220: `werkmeister budget fits <workspace> [--wait] [--json]` says whether a workspace's `feature up` would be admitted now with nobody queued, using the scheduler's own sizing and admission (the Mac's load over `budget.host_load_mac` counts as doesn't fit). A fit reserves its cost for 10 minutes or until its containers run, so a session started on it counts before its first `feature up`. Exit 0 fits, 75 not yet, 1 never fits. Core exports `fitsNow`. The next-wave skill's `start-rest.sh` starts the rest of a wave in rank order as the budget fits, at most 4 sessions at once.

### Patch Changes

- 5490155: SW-627: a service's registered test command is no longer allowed segment by segment on the host, and an autonomous gate outside a person's terminal refuses a branch-rewritten `test:`, `lint:` or `release_check:` in a container that holds the docker socket or host folders. Existing workspaces drop the old rules on refresh or `werkmeister machine migrate`.
- 10f3399: SW-1229: once every `focus` workspace has merged and one still waits for a release, the `check-in` result's `release` names each repo's open Changesets version PR (head `changeset-release/main`) with its changeset lines, CI state and the wave PRs it does not list. The check-in and next-wave skills show it and ask the person to release it; nothing merges it.

## 0.117.1

### Patch Changes

- abd9629: SW-1247: `with-fixture-workspace --then-write <path> <text>` is a step that creates (or replaces) a stage output, `stages/<stage>/output/<name>.md` (never a `pr-*` PR file), in a folder that already exists, such as `stages/<first>/output/decisions.md`, so a gate exercise can seed the follow-ups check. `--then-append` still refuses a missing file.

## 0.117.0

### Minor Changes

- 64d9492: SW-122: workspaces no longer export `SANDBOX_FEATURE`, the pre-SW-106 name for `WERKMEISTER_FEATURE`. It is gone from the generated `.env`, the compose environment, `werkmeister feature test`'s env and turbo's `passThroughEnv`, and the own-container guard reads only `WERKMEISTER_FEATURE`. A Playwright suite or script that still reads `SANDBOX_FEATURE` must read `WERKMEISTER_FEATURE`; an existing workspace drops the old line at its next `werkmeister workspace init`. The feature-test skill's host command now sets `WERKMEISTER_FEATURE` (the scaffolded config never read the old name). `machine migrate` now lists any workspace whose `.env` has no `WERKMEISTER_FEATURE`.
- 334f9cb: SW-964: Jira attachments. `werkmeister issue view` lists an issue's attachments (name, size, type; `--json` carries them as `attachments`), and `issue view --attachments <dir>` saves them into `<dir>`. Each download is built on the configured Jira site from the attachment's id, so the token never goes to a URL the tracker returned, and a file name can't write outside `<dir>`. `workspace init` writes an `## Attachments` list into `.werkmeister/issue.md`, so a brief points to an attached mockup instead of calling it unavailable. GitHub issues have no attachments (their files are links in the body). The SDK exports `IssueAttachment` and the optional `IssueTrackerStrategy.downloadAttachment`.

### Patch Changes

- 50c24dd: SW-1155: `workspace init` with no free feature slot now still writes `.werkmeister/werkmeister-context.md` in full (How to validate, Test commands, container names), with only the slot, host ports and localhost health check marked pending. Once a slot frees, `werkmeister feature up` (and the PR gate) writes `compose.yml`, `.env` and the context file's ports itself, so the workspace no longer needs a `workspace init` rerun. When `feature up` moves a feature to another slot, it now rewrites the context file's ports too.
- 7ed2032: SW-1244: `werkmeister machine migrate` now commits what it regenerates in each workspace (`.werkmeister/bin/with-temp-home`, `with-fixture-workspace`, `.claude/settings.json` and its permission record) on the record branch as `chore: regenerate workspace scripts`, and a `workspace init` rerun commits the two scripts with the contracts. A running workspace's record branch no longer shows generated files its session didn't write.
- 85415b4: A failed `pr gate` row reads the load once and uses it for both its `failed under host load N (over L): rerun` line and its closing `host load a / b / c … on N cores` note. On macOS and Windows that is the Docker VM's load, so the note no longer shows the Mac's near-0 loadavg under a rerun line that says 90 (SW-1249).
- c1a9a62: SW-1256: `budget status` and the pane's `budget` tool now read the Docker VM's load at most once every 5 minutes (was 1), so an open pane no longer starts a `docker run alpine` probe every minute on the machine whose load it reports. Admission and `with-temp-home` read the load as before.
- c19f845: `pr gate` maps a service a branch renames to its compose id through the service's own `path:` first. A `repo:` block's `path_mappings` entry for the same service (SW-450) comes earlier in the merged registry, and when the machine registry had no entry for that path the rename went undetected and the gate tested from the old container (SW-498).

## 0.116.0

### Minor Changes

- 5d0a7cb: SW-1231: claude workspaces now keep their instructions in `AGENTS.md`, like every other harness, and `CLAUDE.md` becomes the one line `@AGENTS.md`. Claude Code loads that import on every version, even under a folder that has its own `CLAUDE.md`, which turns off Claude Code's native `AGENTS.md` fallback. Re-run `werkmeister workspace init` in a workspace to migrate it. Its old `## Handoff Notes` are kept as a note.

### Patch Changes

- c72cc4b: Compose generation refuses a sidecar name that two services declare in `extra_services`, or that a service or setup service in the feature already has, naming both: each sidecar is its own compose service and container, so a repeated name wrote a duplicate key that `docker compose up` rejected (SW-1233).
- 653e120: `machine clean` now finds an orphaned `extra_services` sidecar volume (a removed feature's `<feature>-pgdata`), and removes a per-feature volume only when that feature's compose project created it, so another project's `myapp-pgdata` is never deleted (SW-1234).
- 3cf1303: SW-538: pausing an OpenCode workspace no longer rewrites `opencode.json` and its plugin or prints `Wrote …`. `hooksAvailable()` is now a pure check, and the hook writers (workspace init, `feature up`, the `hooks` tool) write OpenCode's files through `writeHarnessHooks()`.
- ccc7ec4: SW-876: importing the Codex harness no longer calls into `node:child_process` at load, so a test that mocks it without `execFile` can still import it.

## 0.115.1

### Patch Changes

- a581131: SW-1225: rule 5 of the generated `pr-rules.md` and the `pr watch` conflict wake now say to run `werkmeister pr push <repo>` as a plain command from the workspace root, with no `cd … &&`, pipe or redirect, and why: a Claude Code allow rule matches only when every segment of the line does, so any extra segment sends the line to auto mode's classifier, which can refuse it as a force-push.
- 14c6b16: `werkmeister-core/worktrees` exports `RUNTIME_FILES`, the runtime files a workspace's `.gitignore` carries, so tests build their expected ignore lines from it (SW-1237).

## 0.115.0

### Minor Changes

- f268ea6: `workspace.create` and `workspace.init` metrics lines record the run's `work_type`, and `metrics rebuild` backfills it from each record branch's `workspace.yml` (`unknown` when unreadable). The `metrics` and `metrics-trends` tools take a `work_type` filter, the report adds `byWorkType` (cycle and lead time, column p50/p90, waits and cost per type), and a flow card is past p90 against its own type's column p90, or the pooled one below 5 runs. The dashboard's Flow and Metrics tabs get a work type selector, the cycle-time scatter is coloured by type, and the Flow tab adds a "where the time goes" chart of median minutes per column, one bar per work type (SW-1212).

### Patch Changes

- 8cb166b: A workflow folder symlinked into `~/.werkmeister/workflows/` from a repo now gets a repo workflow's grants, not the user grants: `grantsFor` compares real paths (SW-1122).
- e3460ee: Autonomous workspaces now pre-approve `werkmeister feature stop` and `werkmeister feature stop <own feature>` (and the legacy `stop` spellings), exact, so the implement stage's stop and the run limits' stop after `pr open` no longer prompt. `stop infra` and another feature's name still ask. As any stop does, it frees the feature's capacity, so a waiting workspace may start. A bare `feature stop` now refuses `FEATURE=infra` read from a `.env`; `werkmeister infra stop` stops shared infra (SW-1215).

## 0.114.0

### Minor Changes

- 3067449: `usage.json` records tokens per ICM stage and after the last stage; `metrics-trends` and the Metrics tab show tokens and cost by model, cache-read share, per-ticket cost with the five costliest tickets, tokens per stage and spend on abandoned work, with how many workspaces had no price (SW-1100).
- 5fa4338: SW-1236: on macOS every start the scheduler admits (`feature up`, `feature up --service`, the gate's container starts, the queue's grants) waits while the Mac's own 1-minute load is over `budget.host_load_mac` (default 4 × CPUs, `0` off), says `host load N is over L (budget.host_load_mac)`, and preempts nobody; the daemon starts a waiter held by load once the load falls. `budget status` shows each load's reading beside its limit: the JSON's `host_load` is now `{ vm: { load, limit }, mac: { load, limit } | null }` instead of the VM limit alone, and the text reads `Docker VM load 3.1 (limit 24), Mac load 23.5 (limit 48)`.

### Patch Changes

- 70af869: When `pr gate` or `pr open` auto-rebases onto a base that changed a lockfile (`pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock` and other common ones), the `base` row names it and says to reinstall in the container before running a test row by hand: `werkmeister feature up` reruns the install. The gate's own rows already reinstall after the rebase (SW-1181).
- cbbc304: SW-1182: `werkmeister metrics rebuild` now tags in place a `stage.done`, `pr.open` or `pr.merged` line that an earlier rebuild logged without the record branch's `run_id`, so a same-named run's late `pr.merged` stops leaking into a run's slice on machines that rebuilt before SW-1158. Lines from branches with no `run_id`, and every other event, are left byte for byte.
- ce87db9: A `pr gate` test row whose only failures are timeouts (vitest's worker RPC timeout, or a test that timed out), and that ends with host load over `budget.host_load` (the Docker VM's on macOS), no longer fails the gate as red. It ends with `failed under host load N (over L): rerun` and the gate exits 75, as for no capacity. An assertion failure, a type error, or the same timeouts at normal load still fail (SW-1184).
- c3f5eee: SW-1189: `pr status` and each `pr watch` poll check whether a PR head's `ci.result` is already logged by reading only the month file of the last check's end, where that line is written, instead of rereading the whole metrics log (and its git calls) on every poll.
- 8211f71: The `pr gate` follow-ups check no longer reads a decision's `Options:` list. A decided "defer, no ticket" item whose only "follow-up" wording sits in an option nobody chose now passes. A chosen answer that promises a follow-up with no issue key still fails (SW-1192).
- f928474: When `gh pr create` or the push fails inside `werkmeister pr open`, it reads githubstatus.com (5 s timeout) and, if Pull Requests or Git Operations is not operational, adds a line naming the component and its status, saying nothing was created and to retry once githubstatus.com shows it operational. If the status call fails, nothing extra is printed (SW-1198).
- 4af761b: `werkmeister-context.md` § Test commands says each line runs in the container it names, and each `with-temp-home` line sets `WERKMEISTER_ROW=<container>:<cpus>`. `with-temp-home` prints a warning naming the row's own container when it runs in a container with fewer CPUs (cgroup v2 `cpu.max`), as when the core row ran 16 min in a 1-CPU container against 4–6 min in its own. Rerun `werkmeister workspace init` to regenerate the file and the wrapper (SW-1202).
- dd8f1ab: `pr gate` matches a failed node:test case by its line shape (`not ok N`, with turbo's `<pkg>:<task>: ` prefix), not by the bare words "not ok". A passing test whose name holds "not ok" no longer blocks the SW-744 retry of a row whose only error is vitest's worker RPC timeout, and the failing-test lines above a red row's tail leave such passes out (SW-1230).
- 0594887: SW-1246: a capacity grant's "continue" (`Capacity freed: … Continue where you left off.`) now reaches a session that was mid-turn when it landed, such as one waiting on its own question: in Claude Code the session hook adds it as context to the question's answer or to the next prompt, instead of deleting it as stale on that prompt. OpenCode's hook passes no context back, so there it is still lost, as before. A grant 21 s into an open question had left a CLI session idle for 5.5 h over a feature that was already up.

## 0.113.1

## 0.113.0

### Patch Changes

- ec6ae0d: SW-1026: rule 3 of the generated `pr-rules.md` now says that `werkmeister pr gate --tests` skips the PR-file checks and the release check, so it reaches its lint and test rows in a build stage, before a PR file exists. Before this, the rule said only that the PR-file checks stop the gate before any test command, and ICM build stages read their `pr gate --tests` step as unreachable.
- 3594e80: `feature up` and `feature up --service` no longer give up when compose's 20-minute wait runs out while a fresh worktree's install is still building. They say they are waiting for the setup container, wait for it to exit, then start what compose left Created. They give up after 10 minutes with no new line in its log, naming the container and `docker logs`. An install that fails still fails the start (SW-1159).
- 4903688: A `feature up` or `feature up --service` still waiting on a setup container after 30 s names it: `Installing dependencies in <ws>-werkmeister-install (a fresh worktree takes 10-25 min)`, with the `docker logs -f` command to follow it. A daemon timeout while allocating the slot now says the install is still running and to rerun once it exits, instead of reading as a bare failure (SW-1170; the daemon's slow answer is SW-1235).
- 013380b: SW-1188: the ICM review brief now also tells the review subagent never to read, list or write the real `~/.werkmeister`, the host daemon or another workspace. Anything it needs from them, it asks for or reproduces under a temp HOME. Before, the brief only made writes a Must fix.
- 2c08bfb: `with-temp-home` sends KILL to its command's process group 5 s after it passes on a TERM, so a command that ignores or outlasts TERM no longer outlives the wrapper and leaves its temp HOME behind. A SIGKILL sent straight to the wrapper still runs no trap; send TERM first (SW-1193). Existing workspaces get the new wrapper on `werkmeister machine migrate` or `workspace init`.
- 621730a: `werkmeister pr open` reuses a passing tested gate on the same HEAD, `origin/<base>` and lint and test commands, with a clean tree, so it runs only the PR-file, base, clean, revert and release rows. A failed `gh pr create` keeps the record, so a retry no longer reruns the tests. A passing `pr gate --tests`, `pr gate` or `pr open` writes the record (`.werkmeister/logs/gate-pass-<worktree>.json`), and a failing one deletes it. The fixture gains `--create-fails`, which makes the fake `gh pr create` fail (SW-1197).
- da2f6f1: SW-1203: the generated ICM implement contract (feature and refactor) runs `werkmeister pr gate --tests` once, after the last review round has no open finding the person wants fixed, and never while a review runs. Between fixes it reruns only the test files a fix reaches and the cheap rows. It runs `werkmeister feature stop` before the review and before a browser check that doesn't use the test containers. The implement and propose contracts now say what the gate does with its containers: a failing gate stops the ones it started, a passing one leaves them running, and the idle reaper stops idle ones. So before a test after the gate, start the service's container with `werkmeister feature up --service <name>` if it is not running.
- f02b567: SW-1208: the ICM stages that settle a design (01 reproduce, 01 research) now ask, in their pre-approved-input step, whether a widened path runs with no person present (headless, unattended, a relay or callback). If it does, it gets the unattended deny floor unless the design says why not. So the decision is made at 01, not found at review.
- 3eea735: SW-1210: step 0 of the generated ICM first stage (every work type) now says that when the repo's `Release check:` is `changeset status`, a question on whether the change needs a release entry offers two answers: an empty changeset (`changeset add --empty`, no release) or a patch or minor entry, never none. The release check fails on a changed package with no changeset.
- 238d5be: SW-1213: while a `werkmeister pr gate` runs, it keeps `.werkmeister/gate-running` in the workspace: written at start, touched every minute, removed when the gate ends. The werkmeister plugin's Stop guard stays quiet about proposed items while that file is under 3 minutes old. So a stage turn that ends to wait on its gate is no longer told to ask its proposed review.md. The first stop after the gate ends is. A marker left by a killed gate stops counting after 3 minutes. The file is in the workspace's managed `.gitignore`.
- 98642ae: Compose generation refuses a sidecar's named volume that another container in the feature also mounts: a bare `extra_volumes` name is one `<feature>-<name>` volume, so two postgres sidecars naming `pgdata` ran on one data dir. The error names the volume and every container mounting it; give each sidecar's volume its own name. Services and setup services still share a named volume, as caches do (SW-955).
- 48a2dd8: An on-demand service the PR gate or `feature up --service` starts now reaches its checked-out `depends_on` at their containers, which compose starts alongside it: its `.env.<svc>` carries those dependencies' `<SVC>_URL`/`_HOST`/`_PORT`, and its `{dep}` references in `environment:` resolve the same way. Before, an all-on-demand workspace pointed them at `k8s-forwards`. A workspace's own `env_vars` still win (SW-956).

## 0.112.2

## 0.112.1

## 0.112.0

### Minor Changes

- 4796103: SW-1099: the dashboard Metrics tab charts stage and ticket time. It shows p50/p90 minutes per ICM stage per bucket (one line per stage), a stage heatmap, the bottleneck stage with its share of stage time ("03_implement: 54% of stage time"), each stage's time split into waiting on a person, waiting on capacity and working, and lead time from the first turn to merge and to release, with the five slowest tickets linking to their Flow timeline (`#flow/<workspace>`). Every chart follows the version filter. `metrics-trends` stages gain `totalMinutes`, `personMinutes`, `capacityMinutes` and `workingMinutes`, and each row and version slice a `slowest` list. Flow's scatter now shows cycle time only; lead time moved to Metrics.

### Patch Changes

- 302fe96: SW-1139: in a grouped workspace, `werkmeister pr gate` (and `pr gate --tests`) has a `revert` row. It reverts each commit in `origin/<base>..HEAD` alone in a throwaway worktree off HEAD, then removes it, and fails naming each commit that conflicts (`<sha> <subject>` and the files). The ICM commit stages tell a grouped run to put each ticket's new tests in a file of its own and keep tickets off adjacent lines. Single-ticket workspaces get neither.
- 80f094c: SW-1143: when a stage contract drifts, `werkmeister skills check` also names a service's `stages:` text in the registry (after `werkmeister registry sync`) as a cause, not only a werkmeister upgrade. A malformed `stages:` entry prints as one `[err]` line from `skills check` / `skills sync` and the MCP `skills` tool, as `workspace init` does. docs/registry-fragments.md § Stage text says `werkmeister skills sync` brings an edit into an existing workspace.
- 9c4562d: SW-1157: every ICM human check tells the agent, before it ends the turn, to `grep -l "status: proposed" stages/*/output/*.md`, ask every hit, and ask again when the question call errors or is interrupted. The werkmeister Claude Code plugin adds a Stop guard. In a workspace with a stage output still at `status: proposed` and no answered AskUserQuestion since the last prompt, it blocks the stop once and names the files.
- 3e9d473: SW-1160: the bugfix `01_reproduce` stage contract asks, when the fix changes a shared writer or adds persisted state, for each caller that writes another workspace's files or the machine's (a migrate or sweep across workspaces, a daemon, close-out), how the change reaches each, and a test per such caller.

## 0.111.0

## 0.110.1

### Patch Changes

- 5a1f9a9: Under `with-temp-home` (`WERKMEISTER_TEMP_HOME` equal to `HOME`) or a fixture run, werkmeister no longer reaches the user's telepresence daemon. `infra intercept`, `--leave` and `--status` refuse with the reason (`HOST_SESSION`) before any telepresence call, `feature down` leaves no intercept, and status reads no intercepts. The daemon runs once per user, not per HOME, so a temp HOME could switch the namespace it is connected to, detach or uninstall another workspace's intercept, or quit it (SW-1074).
- 089ce00: `with-temp-home` exports `TURBO_TELEMETRY_DISABLED=1`. Its fresh HOME made every `turbo` run a first run, so each test row and gate run could send Turborepo's telemetry (SW-1117). Existing workspaces pick the new wrapper up on `workspace init` or `machine migrate`.
- ae0a91c: `with-fixture-workspace --workflow` exits 2 when the `--workspace` file sets a `context_strategy` other than `icm`. The file used to win, so the fixture initialised as jit, never read the seeded workflow, and exited 0 (SW-1120).
- c67c32f: `with-fixture-workspace --workspace-repo` seeds `<repos_root>/sandbox-workspace` as a clone of the fixture's record origin, as `machine setup` would, so `--then metrics rebuild` reads the record branch instead of failing "no workspace repo". `--pr-field url=https://github.com/o/<repo>/pull/<n>` sets the PR file's link. A `--then` step after a close-out that deleted the workspace folder runs from the fixture root; it used to exit 1 with no message (SW-1126).

## 0.110.0

### Minor Changes

- 7847fec: SW-1092: `werkmeister workspace serve --dashboard` serves the workspace's werkmeister worktree's built dashboard (`apps/cli/dist/dashboard.js`, no host install) for a stage 03 browser check. It runs on 127.0.0.1 under a fresh temp HOME seeded with a workspace in each lifecycle state, transcripts and a metrics event log, with an env built from nothing: docker, the Terminal/VS Code launcher, `claude`, `code`, `kubectl`, `gh` and `werkmeister` are stubs that log to `side-effects.log`, and `DOCKER_HOST` and the daemon address are dead. The werkmeister-dashboard Validation text names it; run `werkmeister registry sync` to pick that up. New core export `werkmeister-core/dashboard_seed`.
- 7801edb: SW-405: coverage goes into the metrics ledger. A new `coverage` event records one package's lines, branches, functions and statements % with its test count and duration. The PR gate logs one per package report its test rows write (`source: "gate"`), and `werkmeister metrics rebuild` imports CI's `coverage-summary` artifacts (`ci-pr`, `ci-main`). Close-out writes `coverage.json` to the record branch with the coverage of each PR's changed files. werkmeister's own gate rows now run `test:coverage`.

### Patch Changes

- 35eb6f4: SW-1110: a gate's start of a queued feature no longer races the waiting queue's start of the same feature. Two `docker compose up`s of one feature now run one after the other, so neither SIGTERMs the other's containers. A grant skips a feature that a direct start (a gate's, a person's `feature up`) took out of the queue after the grant read it, so it starts once and its session gets no false "Could not start" message.
- b58e641: SW-1115: a capacity wait that holds off releasing its running containers because a `docker exec` runs in them now holds for 5 minutes at most, then releases them anyway and records why, as any release does. An exec that never ends (a watch-mode test run, an attached shell) no longer holds the set for the whole 30-minute gate wait, and two gates doing that no longer deadlock.
- 083ae11: SW-405: every package measures V8 unit-test coverage with `pnpm turbo run test:coverage`, which writes per-package HTML, lcov and summary reports and a merged `coverage/summary.json`. CI reports it on each pull request, with the change against main. Report only: no threshold. The builds now write source maps; the published `werkmeister-core` leaves them out. Core's `COVERAGE=1` switch (SW-756) is gone: use `test:coverage`. See docs/coverage.md.

## 0.109.0

### Minor Changes

- d4e7820: Team view of the metrics (SW-1104). Close-out pushes the run's own lines of the event log as `metrics.jsonl` on its record branch. `werkmeister metrics rebuild` adds every teammate's slice to your log and caches each record branch's `usage.json` with the branch's git author email (`~/.werkmeister/metrics/usage-branches.jsonl`). The `metrics` report (`metricsReport`) now covers everyone: it adds `releases` (distinct release tags in the range, per week, for deployment frequency) and `usage.byPerson` (with lead time), `usage.byProject` (ticket key prefix) and `usage.byModel`.

## 0.108.1

### Patch Changes

- 3aacd1c: New `metrics-trends` MCP tool and `metricsTrends` SDK call (SW-1097): one row per day or week over 7d, 30d, 90d or all, with shipped and abandoned workspaces, minutes per ICM stage (p50, p90), lead time from the first turn to merge and to release, tokens and estimated cost by model, cache-read share, active and wall minutes, and gate runs, minutes and first-pass rate. Every row is also split by werkmeister version (`byVersion`), so a release's effect shows. It reads the metrics event log and `usage.json` already on the machine.

## 0.108.0

### Minor Changes

- b1ce5d1: An ICM workspace built from a repo or `~/.werkmeister/workflows/` workflow records it in `.werkmeister/workflow.lock` (source folder, `version`, content hash). After that folder is edited, `werkmeister skills check` reports `template changed since init: <folder>` and names the folder, instead of saying the context layer lags the werkmeister repo; `werkmeister skills sync` updates the lock only when it re-renders. Workspaces built from a built-in workflow get no lock (SW-1078).

### Patch Changes

- 6926147: The dashboard has a Flow tab (SW-782): the flow board from the `metrics` tool, four columns with WIP counts, each card's stage, age and current wait, red once older than its column's p90, with 7d / 30d / 90d / All ranges. A card opens its workspace's timeline (stages, waits, gate runs, PR) and session rows; a session row opens the chat panel on that session. The `metrics` tool takes an optional `workspace` and then also returns that workspace's run as `timeline`.

## 0.107.1

## 0.107.0

### Minor Changes

- b29e983: New `werkmeister pr autosquash [repo]`: folds each `fixup!` commit into its ticket's commit with `git rebase --autosquash` onto the merge-base with `origin/<base>`, a no-op editor and hooks off, in the workspace's own worktrees. It refuses another worktree or branch, a dirty tree, a merge commit from the base and a branch already on origin. The grouped ICM contracts name it in place of the raw rebase, which auto mode refused both ways it can run non-interactively (`git -c` is denied, `GIT_SEQUENCE_EDITOR=` is refused), and every ICM run pre-approves it (SW-1059).
- db41b12: New `werkmeister workspace serve <dir>`: serves a folder inside the workspace on 127.0.0.1 at an ephemeral port (`python3 -I -u -m http.server 0 -b 127.0.0.1 -d <dir>`), and refuses one whose real path is outside it, the workspace folder itself or a dot-folder (its token and `.env` files). The ICM stage contracts name it for a static-page browser check in place of the raw `python3` line, which the autonomous deny list's `Bash(python3:*)` refused (sw-961), and every ICM run pre-approves it (SW-963).

### Patch Changes

- 7b640c2: Under `with-temp-home` (`WERKMEISTER_TEMP_HOME` equal to `HOME`) or a fixture run, werkmeister now leaves the login session's shared state alone. `daemon install`/`uninstall`, `pr watch --install`/`--uninstall` and `machine setup`'s daemon and pr-watch steps skip before any `launchctl` or `crontab` call. `machine migrate` skips its pr-watch step. Caddy reload and start and the host web servers (with launchd's `kickstart`) skip through `sharedProxySkipReason()`. `infra up`/`down`/`stop`/`restart` skip their shared-container half, and the k8s-forwards repair (`infra connect --k8s`, `feature up`) never recreates the shared container. launchd, the crontab and the docker daemon are keyed on uid and `DOCKER_CONFIG`, not HOME, so a temp HOME used to reach the real daemon and Caddy (SW-1054).
- 5a4a58a: An `extra_services` sidecar's `health_endpoint` now reads as a service's does (SW-1056): `""` is a TCP connect, where it used to mean no healthcheck at all, so `depends_on: service_healthy` can order an app after a MySQL, MariaDB or memcached sidecar. `redis`, `postgres` and a path run the same probes a service runs (each passes when its tool is missing from the image), and an unset one is still the Redis probe.
- cbde546: `werkmeister registry sync` and `werkmeister machine setup` (and `--check`) now list each forwarded service with no `health_endpoint` (SW-1061). Since SW-939 such a service is probed as `GET /health`, so a gRPC or raw-TCP one fails its probe and the k8s forwarder restarts its tunnel every 45 s. Set `health_endpoint: ""` on a non-HTTP service. The default is unchanged.
- ca828cc: When `werkmeister pr open`'s auto-rebase applies cleanly but both sides changed a file the repo marks `linguist-generated` in `.gitattributes` (a snapshot, a lockfile), the base row now fails and names it before the tests run, so the agent regenerates it instead of a stale line-merge failing the test row minutes later (SW-987). PR rule 5 says the same for a manual clean rebase. werkmeister marks its JIT snapshot, man pages, `docs/cli-reference.md` and `pnpm-lock.yaml`.

## 0.106.2

### Patch Changes

- 67c9bcc: Internal: the activity set that promotes a done signal to Working is built from the one that promotes an idle signal, so the Done and Idle chips cannot disagree again. No behaviour change (SW-1018).
- ca67044: A passing `pr gate` or `pr gate --tests` now leaves the containers it started running (row: `started … for the gate, left running for \`pr open\``), so the `pr open`after it finds them up instead of queueing for capacity again (SW-1046). The idle reaper and preemption still reclaim them. A failing gate, and`pr open`'s own gate, stop them as before; with several PR files this holds per file.
- 75d5149: A background test or gate run (`run_in_background`) longer than 30 minutes keeps reading `Running tests` (or `Running in background`) instead of dropping to idle, and gets the same `overrides.stalled_tool_minutes` limit as a foreground tool call, 90 when unset (SW-1047). A hung background run reads `stalled: idle` past that limit; 30 minutes later the card takes it for a missed exit and stops showing it.
- 1a99112: `pr status` and `pr watch` passes on one workspace now run one at a time, so a PR that merges while both run writes one `pr.merged` (and `release`) metrics line and moves its issue once.
- 8a52684: A service with no `health_endpoint` now gets the same probe everywhere: `GET /health`, which the compose healthcheck already used (SW-939). The `pr gate` / `pr open` baseline row probed `/` and its k8s forward a TCP connect. An `infrastructure:` forward with none stays TCP-only, and `""` still means TCP. A forwarded _service_ with none changes from a TCP connect to `GET /health` (any answer below 500 passes), so a non-HTTP one registered without the field needs `health_endpoint: ""`, or the k8s-forwards container restarts its tunnel.
- d329530: A service's compose healthcheck now runs the probe its `health_endpoint` names, the one the `pr gate` baseline row runs, and fails when it fails (SW-940). It ended `|| exit 0`, so a local datastore read healthy before it took connections and `depends_on` ordered nothing. `""` is a TCP connect (`nc`, else bash), `postgres` is `pg_isready`, `redis` is `redis-cli ping`, and a path is an HTTP GET that passes below 500. An image without the probe's tool still passes, as before. A dependency whose probe still fails after its start period and retries (about 6 minutes) now fails `up` for the services that depend on it.
- 2c5fdf6: `pr gate` / `pr open` skip a `Baseline…` section of `exercise.md` (from its heading down to the next heading of its level or higher), so the FAIL rows that record a bug before its fix no longer fail the exercise check (SW-941). A FAIL anywhere else still fails it. The ICM contracts and the `w9r-test` skill name the heading.
- f332481: A `pr gate` / `pr open` that waits out capacity no longer reads as a failure (SW-981). Each service's capacity wait prints once (a second attempt that waited again adds no row), the lint, test, baseline and release rows it left without a container read `not run: waiting on capacity`, and every such row is marked `-`, not `✗`. The exit stays 75.

## 0.106.1

### Patch Changes

- 4861bad: `werkmeister issue start` now writes an `issue.start` metrics event when it moves an issue to In Progress, and the `metrics` tool starts cycle time at a workspace's earliest `issue.start`, falling back to its first turn (SW-1034). Each ticket row gains `inProgressAt`, the start it used, or null on the fallback. Lead time still starts at the first turn.

## 0.106.0

### Minor Changes

- 242cbba: New `budget` MCP tool (SW-1006): the scheduler's budget, slot leases, what each running feature holds and what each waiter needs, the same object `werkmeister budget status --json` prints, so the VS Code view and the /workspaces pane can read it from the daemon. A per-workspace token may call it, like `resources`. The CLI and the tool share one read, `budgetStatus()` in `werkmeister-core/budget_status`.
- 3e233ac: `workspaceState` now flags a stalled workspace (SW-1007). `stalled` is `{ reason, since }` or null. A workspace is stalled when the agent reads working but no session file has been written for 30 minutes (`idle`), when it has waited for capacity for more than 30 minutes (`capacity-wait`), or when it shows a `crash-loop` or `session-died` need. A question or approval waiting on a person is not stalled by itself. The new `oldestNeedMs` gives the age of the oldest needs-you item in ms. Both limits are `overrides.stalled_idle_minutes` and `overrides.stalled_wait_minutes` in `~/.werkmeister/config.yaml`, 30 when unset. The MCP `status` tool's output schema lists both fields.
- c7d71e0: New `metrics` MCP tool (SW-781), and `metricsReport` on `werkmeister-core/sdk`: for a range of `7d` (the default), `30d`, `90d` or `all`, it returns the flow board of open workspaces (working with its ICM stage, ready, pr-open, awaiting release), each card's age and current wait, each column's age p50/p90, waits by cause per week (person, capacity, PR open → merge, gate retries, release), cycle and lead time per ticket, and cost, tokens, active and wall time, turns and gate first-pass rate. It reads the metrics event log, each workspace's state and `usage.json` from the workspace record branches already on this machine; it never fetches. Cycle time starts at the workspace's first turn.

### Patch Changes

- 6d8aa3d: `werkmeister feature stop` and `feature down` now take a start that waits for capacity out of the queue (SW-1017); a stop of a start that never ran says it left the queue and exits 0, rather than "not running". A `feature up --service <name>` while the whole feature waits replaces that wait and starts just that service, rather than failing with "waiting for capacity". Preemption, the idle reaper and a gate's own release still keep a feature's place.
- a97c6a6: A granted capacity start is no longer reaped before its session hears of it (SW-1024). The workspace's own session now takes a pending "continue" (`.werkmeister/resume-nudge.json`, from a grant or Resume) as a prompt at its next band poll, not only when the root `/workspaces` pane is open. The idle reaper keeps a feature while that "continue", left less than `idle_stop_minutes` ago, is undelivered and a session is open (`kept (continue not yet delivered)`).
- ef08da5: A workspace that was open when `werkmeister metrics rebuild` ran no longer gets a second `stage.done` for a stage rebuild already logged (SW-1025). Rebuild writes no claim file, so the live sweep wrote the same stage and commit again. It now skips a filled, unclaimed stage that the log already has for this workspace's history, and claims it. Stage timings were already right; readers that count lines now see each stage once.
- 590ff65: The `budget` tool and `werkmeister budget status` read the Docker VM's core count once per process on macOS and Windows (SW-1028), not with a `docker run` on every call. A pane polling the tool every 30 s no longer starts a container per poll. A VM resized while the daemon runs keeps its old count until the daemon restarts.
- 6438e3a: Closing a Claude session no longer takes a waiting workspace out of the capacity queue (SW-1033). The SessionEnd auto-stop (`auto_stop`) now skips a workspace whose whole start is queued: its containers are already stopped, and the plain stop it ran dropped the queued start and its `waiting.json` (SW-1017).
- e1f4955: A long tool call, such as a 35-minute `pr gate` or test run, no longer reads `stalled: idle` at 30 minutes (SW-1037). Claude writes nothing to the transcript during one tool call, so while a foreground tool call runs the idle limit is `overrides.stalled_tool_minutes` in `~/.werkmeister/config.yaml`, 90 when unset. A hung run still reads stalled after that.
- 6d439fb: A preempted workspace now goes to the head of the capacity queue, not the back (SW-1039): it was admitted before every start waiting now, so the next room that frees starts it first. It still preempts an idle feature only after waiting 5 minutes, as any plain queue head does.
- e5acf38: A waiting workspace's queue position is now its place in the queue at the moment it is shown, the same number `werkmeister budget status` prints (SW-988). The VS Code tree, the /workspaces pane, `status` and the capacity hook's texts all showed the number stored when `waiting.json` was written, so every preempted waiter kept the back-of-queue number it was given ("position 7" for six features at once).
- 9700b23: A feature the scheduler started less than 5 minutes ago is no longer preempted by another agent's start (SW-989). Before, a grant pass started the queue head and then the next head stopped it at once: its session had not had a turn yet, so it ranked idle, and over-budget autonomous features rotated every 2-3 minutes without one finishing. Inside the hold it ranks working, so only a person's start can stop it. Each preemption now writes a `queue.preempt` event to the metrics log with the stopped feature, its rank and the feature it made room for.
- c79962f: When the capacity hook holds a command because the workspace looks queued, its message now tells the agent to run `werkmeister budget status` and, if that lists the workspace under Running, to rerun the command: the queue entry is stale and the rerun goes through (SW-991). Agents had stopped and asked a person instead. Every path that puts a feature in the capacity queue now writes a `queue.wait` event with a `reason` (`waiting for capacity`, `preempted` or `requeued`), so a stale `waiting.json` can be traced to its writer.
- d3c032f: The metrics Flow reader counts one `pr.open`, `pr.merged` and `release` line per PR (SW-997). A racing `pr watch` and `pr status` could write the same `pr.merged` line twice and inflate the PR-wait total.
- edb55b1: When a gate row fails because its container stopped while the row ran, the gate now says so, names who stopped it from werkmeister's stop record (when and why, such as a preemption or the idle reaper) or says that werkmeister recorded no stop, and exits 75 with "rerun `werkmeister pr open`", rather than reporting the change as failing (SW-998). A gate that is running already counted as busy, so preemption and the reaper keep it; a test now pins that for preemption too.

## 0.105.0

### Minor Changes

- bf37394: New `werkmeister metrics rebuild` (SW-780) backfills `~/.werkmeister/metrics` with work from before the event log existed. It writes `stage.done` from record-branch stage commits, `pr.open` / `pr.merged` from GitHub's `createdAt` / `mergedAt` for each PR file, and `ask` / `answer` pairs from the Claude Code transcripts still on disk. It reads the workspace repo through a temporary bare clone that it removes on exit, and never fetches into the shared checkout. Re-running it adds nothing. `recordEvent` now returns whether the line was written.

### Patch Changes

- c82b6d6: ICM `01_research` runs its value grep with one `git grep` from the repo root across every package and app, not only the package the change touches, and records the command and its scope in `inventory.md` (SW-1002).
- e3e0790: The ICM `04_propose` contract no longer asks the agent to push the record branch (SW-1011): `werkmeister pr push` refused there before a PR was open, so runs fell back to an un-pre-approved `git push`. The step now says to commit the record and leave the push to `werkmeister pr open`. Rule 1 of the PR rules and the workspace `CLAUDE.md` router say the same: `pr open` and `workspace close` push the record.
- 10dc619: A doc-comment slip no longer stops `werkmeister feature up` for the werkmeister repo's own services (SW-1012). The `werkmeister-install` setup container used to build every package, and docs-site's typedoc treats a missing doc comment as an error, so the install exited 4 and no container started. It now builds every other package first, and that build still fails the install. Then it builds docs-site, and a failure there only prints a warning. The docs-site test row and the lint row's `docs:sdk` still fail on the slip. When a setup container does fail, the `Failed to start …` error from `feature up` (with or without `--service`) and the gate's service starts now ends with that container's name, its exit code and its last 20 log lines. Before, the cause showed only in `docker logs`.
- 43943c5: The generated issues guide says where an autonomous workspace's `werkmeister issue create --body-file` must live (SW-948): a file inside the workspace, not `-` (stdin) and not a scratchpad or temp path, which `issue create` refuses.
- 47e68d4: Brief generation never asks for an acceptance criterion that reads the real `~/.werkmeister` (SW-996): the starting-prompt format and the ICM first stage's brief step say to prove a temp-HOME-only write with a test assertion instead.

## 0.104.1

## 0.104.0

### Minor Changes

- 6a36c01: A Jira issue's parent epic now shows where its context is read (SW-633). `werkmeister issue view` prints `Parent: <KEY> <summary>` and the epic's description, where an epic keeps the links its stories cite. `.werkmeister/issue.md` stores the same under `## Parent`, and the workspace's `## Issue` section (BRIEF.md, CLAUDE.md) names the parent. The REST fetch asks for the `parent` field and reads the epic in one more request; when that request fails, the key and summary still show. The Atlassian-MCP fallback and GitHub issues show no parent.
- 84c6fa1: The metrics event log records questions to the person (SW-776): `ask` when a session calls AskUserQuestion, ExitPlanMode or Desktop's wrap_up with an ask, and `answer` with `waited_s` when that ask's own tool returns (or, for a wrap_up ask, at the next prompt). Other tool calls write nothing.
- dbe33fc: A `stage.done` metrics event (SW-777), with the stage and the record-branch commit that first filled its `output/`, timed at that commit. The agent-state hook writes it after the tool call that follows the commit, and close-out writes any it missed; a claim file per stage under `.werkmeister/stage-done/` keeps it to one per stage, also across parallel tool calls; `usage.json` counts an event only when its commit is in the workspace's history, so a reused workspace name does not pick up an earlier run's times. `usage.json` stage minutes now come from these events, or from that commit when there is no event, and the oldest output mtime only when the stage has no commit. A stage never counts negative minutes, and two stages committed together no longer get split by their files' mtimes.
- c6d49ed: Each gate run (`pr gate`, `pr gate --tests`, `pr open`, the MCP `workspace-pr gate`) writes a `gate.start` (run id, `retry`: the workspace's earlier gate runs) and a `gate.end` (run id, `exit`: 0 pass, 75 retry later, 1 failure) to the metrics log under `~/.werkmeister/metrics/`. The run count is kept in the workspace's `.werkmeister/gate-runs`, which `pr open` commits to the record with the gate logs (SW-778).

### Patch Changes

- 0e97ac7: The workspace card shows one state word (SW-953). The agent chip reads Working whenever the session itself works (tests, a tool, a background agent, thinking), not only after a finished turn, so it no longer says Idle beside "Thinking" or "Background agent running". The activity line is the chip's detail: it is left out when it only restates the chip (no "Done" beside "Idle"), Thinking's time is when the session was last heard from rather than when its turn began, and a Thinking silent for 30 min or more reads dim as "Thinking · last heard 40 min ago". Same in the VS Code view, the /workspaces pane and the dashboard.
- 67821d2: PR rules rule 3 (SW-982): a background gate or `pr open` job takes no trailing `echo "exit $?"` (its 0 replaces the command's exit code in the completion notice), and `pr open` runs only after a `pr gate` log shows `<repo>: gate passed` for every repo.
- 6c66c97: The feature `03_implement` contract's fail-first step (SW-983) parks the change in a temporary WIP commit, never the shared stash, before the rebuild.
- 193fad7: The feature `03_implement` contract's fail-first step (SW-990) writes the change and its tests with no container and starts it at the first fail-first run: park the change in a WIP commit, check out the unfixed source, `feature up` and run the new tests, then restore the change, build and test; `feature stop` when a long stretch of editing follows.

## 0.103.1

## 0.103.0

### Minor Changes

- e7bfd9a: `pr open` and `pr status` write `pr.open`, `pr.merged` and `release` to the metrics log (`~/.werkmeister/metrics/events-YYYY-MM.jsonl`), timed by GitHub's `createdAt` / `mergedAt` and the release tag's date, not the local clock (SW-779). A PR whose time can't be read gets no event and a warning.

## 0.102.0

### Minor Changes

- bbad16f: `pr open` rebases a branch not yet pushed onto `origin/<base>` when it is behind and the rebase applies with no conflict, then tests the result; the base row says how many commits it rebased onto. A conflict aborts the rebase, leaves the branch as it was, and fails the base row naming the files. `pr gate` still only reports a branch behind its base (SW-857).

## 0.101.2

### Patch Changes

- 2e3288a: The feature research contract now re-reads `decisions.md` before its self-check: every fact about an external tool's behaviour names the tool's version and the command that confirmed it, or is marked `unverified`; a fact with neither fails the check (SW-516).
- 6fc05ab: JIT is marked experimental and ICM the supported strategy (SW-518): in the `--context-strategy` help of `workspace new` / `workspace init`, in the create form (the Workflow select shows "jit (experimental)" through `ui:enumNames`; the stored value is still `jit`), and on each docs page that names JIT. `docs/context-strategies.md` adds the triage rule: a JIT-only bug is filed but not scheduled unless it also breaks ICM. ICM was already the default for new workspaces.
- c334de0: The feature research contract now points to each touched service's How-to-validate text, so a research-stage rule there (the harness-adapter recipe, for one) applies before any decision is settled. The werkmeister-core harness recipe also asks to pin the harness version, load a probe plugin that logs every event and tool hook, and capture the `session list` and session-export output shapes (SW-533).
- 320bd8b: The ICM fix and implement contracts now apply the pre-approved-input rule to any allow rule or pre-approved command the stage itself adds: list what each accepted value can reach, allowlist by default, and put that list in the stage output and in the question that asks for approval (SW-821).
- d693095: The bugfix 01_reproduce contract now asks for the same trailing-argument probes (another feature or workspace name, `-w`/`--workspace <path>`, extra positional args) on every rule a permission fix keeps on the same command, not only on the rule it changes, and the failing test covers them (SW-853).
- 2a94ced: The feature implement contract now says a container start can rebuild from the working tree, so each new test must be seen failing against a build of the unfixed code (build before editing, or park the change and rebuild), and each fail-first run records which build it used (SW-875).
- 1489707: The bugfix reproduce contract's caller step now asks a fix to a shared root or path resolver to list every caller that writes or starts something outside the workspace (a daemon or launchd entry, a proxy config, shared infra, the tool's home folder) and settle how the change reaches each before the fix is decided (SW-885).
- 6ae4928: Rebasing a grouped branch whose per-ticket commits each change the JIT snapshot no longer stops at every step (SW-895). The snapshot is `merge=union` in a new `.gitattributes`, and pr-rules rule 5 and the werkmeister-core validate text name the rebase to run: `git rebase --autosquash <base> --exec '<build> && <regenerate> && git commit --amend --no-edit -a'`. The snapshot test now also fails a file that wasn't regenerated (a union-doubled line).
- ba90398: Before a run fixes a problem outside its own tickets (a flaky test it trips over, say), the issues guide (ICM and JIT) and the bugfix fix contract now ask it to search the tracker for an open ticket, file one if there is none, and cite its key in the commit and the PR, so a parallel run sees the fix is in flight (SW-898).
- f890d98: The bugfix reproduce and fix contracts now ask a permission-rule change to list each pre-approved command's options that reach outside the workspace, in every form the tool accepts (unique-prefix long options, bundled short flags, `--opt=value`), give each a deny, an exact rule or a recorded reason, and check each escape as a must-deny case under the real permission matcher (SW-901).
- f6ab3ab: A grouped PR's fix and implement contracts now say to commit each ticket as soon as its change, test and release entry pass, fold a later fix into its ticket with `--fixup`, and never split a mixed diff afterwards by hunk (`git apply --cached`, `git add -p`); an unavoidable split stages whole-file versions per commit (SW-904).
- 16f4d18: The bugfix fix contract now says how to show a test red: revert the fix in source without losing it (save an uncommitted fix as a patch first; never the shared stash), force-rebuild, run the test, then restore and force-rebuild again; never edit `dist/` or another build output by hand (SW-905).
- 49d5bd6: The bugfix reproduce contract's caller step now finds the call sites, and any help, docs, man pages, snapshots or expected-text tests that restate the rule being changed, with one `git grep` across the whole repo rather than one package, and records the command (SW-908).
- 6469de4: The bugfix reproduce contract now runs the repo's `Format:` command on its failing probe test, and the fix contract folds that probe into the ticket's committed test (or moves it to `stages/01_reproduce/output/`) before the lint chain, so an untracked probe no longer fails the lint chain or the gate's clean-worktree check (SW-914).
- d38413c: The bugfix reproduce contract now asks a fix that adds persisted state (a file, a record field, a marker) to list each write and each clear point (success, failure, the other entry points to the same lifecycle) and give each clear point a test (SW-931).
- 87f1ad6: The bugfix reproduce contract's caller step now treats every route that runs a gated or refused command as a caller to check: the CLI, daemon or MCP tools, the pane, headless wakes, and other harnesses (SW-960).

## 0.101.1

### Patch Changes

- 82d45a2: `machine setup` seeds `~/.werkmeister/model-pricing.yaml` with no model rows (SW-836). The built-in rates price every model, so a later price change reaches the machine; a row you add still overrides the built-in rate for that model. A file seeded earlier is never rewritten and its rows still override the built-ins: to pick up the SW-773 repricing (Claude Opus 4.8, Sonnet 5), delete those rows from `~/.werkmeister/model-pricing.yaml`.

## 0.101.0

### Minor Changes

- e0b19e7: SW-784: usage shows active time beside wall clock. Active time is the time between transcript messages less than 5 minutes apart, so waits on a person and idle stretches don't count. It is `activeMinutes` on the `workspace-usage` tool's result (workspace total and per session, also in its text line) and on `WorkspaceUsage`/`SessionUsage` in the SDK, and close-out's `usage.json` carries it next to `wallClockMinutes` (`schema` stays 1). `usage.md` gets an `Active:` line. Two sessions open at once count their shared time once. OpenCode sessions report `null`.

## 0.100.1

### Patch Changes

- ba39ab3: `internal branch-cli <args>` runs a werkmeister workspace's branch-built CLI (`apps/cli/dist/main.js`) from the host against its real containers, with the installed CLI's root and `node_modules`; it runs only `pr gate` and `feature up`/`stop`/`status`, refuses a missing or stale dist, leaves the shared Caddyfile alone, and its `werkmeister`/`w9r` form always asks (SW-555). The werkmeister repo's install container now mounts the worktree's `werkmeister-install-startup.sh`, so a branch's change to it runs in its own containers.

## 0.100.0

## 0.99.1

## 0.99.0

### Minor Changes

- 3d5fed3: A metrics event log at `~/.werkmeister/metrics/events-YYYY-MM.jsonl` (SW-775): append-only, one JSON line per event, local only. The first events are `queue.wait`, written the first time a feature waits for capacity, and `queue.admit` with `waited_s`, written when that wait ends in an admit. Lines follow `docs/superpowers/specs/2026-11-15-metrics-events.schema.json`.

## 0.98.0

### Minor Changes

- d22467a: VS Code and the dashboard read the workspace state model (SW-558). The VS Code card shows the phase, the activity and every needs-you item, the PR poll's included; the dashboard's Health rows show the same chip, phase, activity and needs list as the /workspaces pane. The agent word (Working, Needs you, Done, Idle) is now `workspaceState.agent { id, since }`.

  **Breaking:** `WorkspaceStatus.claude` keeps only `state`: `claude.agent`, `claude.at` and `claude.question` are gone, and so is the MCP `status` tool's `claude.agent` enum. Read `workspaceState.agent` for the word and `workspaceState.needs` for what it waits on. The pre-SW-487 `.werkmeister/agent-state.json` `sessions{}` is no longer read. Upgrade the VS Code extension with the CLI: an older extension reads `claude.agent` from this daemon's `status` and its Workspaces view fails to load.

## 0.97.0

### Patch Changes

- 29a14c0: SW-888: on macOS and Windows the host-load wait (a setup start in `feature up`, `with-temp-home`, the gate's retry) reads the Docker VM's load from a one-shot `alpine:3` container in place of the host's own load average, which never sees the VM (macOS) or is always 0 (Windows). A busy VM now holds back a setup start as host load does on Linux; an unreadable VM counts as not busy. `budget status` says `(Docker VM load on macOS)` or `(Docker VM load on Windows)`.

## 0.96.7

## 0.96.6

## 0.96.5

## 0.96.4

## 0.96.3

## 0.96.2

### Patch Changes

- 8ff10d0: SW-890: `werkmeister pr push` leases on the PR head the conflict wake saw, not on `origin/<branch>` as last fetched, so a full `git fetch` after a reviewer's commit can no longer let the force-push drop it. `pr watch` records that head as `conflict_head:` in the PR file beside `notified_conflict`, keeps it until the PR settles or the next conflict wake, and wakes again for a conflict flagged before this release (which has none). `pr push` refuses when it is missing, when origin's branch is no longer it, or when the local branch never held it (its reflog), so a commit pushed to the PR before the conflict isn't dropped by the rebase either; it records the head it pushed. Rule 5 and the conflict wake message say so; after an "origin moved" refusal the agent rebases keeping the new commits and hands the push to the person.

## 0.96.1

### Patch Changes

- d52e686: `werkmeister machine detect` no longer refuses to write a fragment because of a clash inside a repo this machine disabled. `validateFragment` leaves out the repos listed under `disabled_fragments` in `services.local.yaml`, as `werkmeister registry sync` does, and takes the overrides file as an optional `localPath`.

## 0.96.0

### Patch Changes

- 6e4b90a: `with-fixture-workspace` and `withFixtureWorkspace` blank `CLAUDE_BIN`, `CODEX_BIN`, `OPENCODE_BIN`, `WERKMEISTER_WORKSPACE_CONFIG` and `WERKMEISTER_CACHE_FILE` instead of passing the caller's through. A fixture step's `claude`, `codex` and `opencode` are now always the failing stubs (OpenCode is newly stubbed), so the Jira fallback to `claude -p` can never reach the real tracker, and the caller's workspace config and issue cache are never read or written. A core test that needs a fake sets one with `withFixtureWorkspace`'s `claudeBin` / `codexBin`; the CLI wrapper has no flag for them (SW-911).

## 0.95.5

### Patch Changes

- 55bc3c0: `with-fixture-workspace` gains `--postmortem` (seeds `postmortem.md`, so `workspace abandon` and `close` run without `--skip-postmortem`), `--worktrees` (each repo a worktree of its source clone on `<user>/demo`, as init makes them, so `pr push` takes it) and `--jira` (a fake Jira for Jira keys, its calls printed as `--- jira calls`). `withFixtureWorkspace` takes `postmortem`, `worktrees` and `jira: true` (calls in `fx.jiraCalls`) (SW-896).
- 4a8f03e: The fixture workspace's ports (`with-fixture-workspace`, `withFixtureWorkspace`) start at 29100 instead of 39100. 39100 is inside Linux's ephemeral range, so a test server or client socket could land on it and fail the gate fixture's port check with `port 39100 held by a host process` (SW-899).
- 1b7e7d2: `with-fixture-workspace --workspace <file>` (and `withFixtureWorkspace`'s `workspace` option) now takes only `auto_stop`, `autonomous`, `context_strategy`, `description`, `group`, `issue_id`, `labels`, `model`, `repos`, `starting_prompt`, `task` and `work_type`. Any other key is refused with exit 2, as `--config` already does, since the wrapper is pre-approved and its arguments are its only limit (SW-900).

## 0.95.4

## 0.95.3

### Patch Changes

- f6bfd16: When werkmeister stops a workspace on its own (preempted, or idle), it records why in `.werkmeister/last-stop.json`, and the "Capacity freed" nudge that brings the session back says who stopped it and which commands that killed (SW-702).
- 27d4ef6: A feature with a `docker exec` running in its containers (a session's test run, not only the gate's) is busy: preemption never picks it and the idle reaper never stops it. `budget status` shows it as `run in flight`. When werkmeister does stop a workspace on its own (preempted, or idle), its session's nudge names each command the stop killed and says to rerun it (SW-856).

  `with-fixture-workspace --running` takes an optional 6th column, the running `docker exec`s, so an exercise can show a busy holder.

- 0270f6f: An allocate inside a workspace container no longer prunes the other workspaces' leases: it sees only its own folder, so every other lease looked gone. Leases are pruned from the host only (SW-860).
- 8977cdb: A start that fails in compose now says `werkmeister feature logs <feature>` shows why, not "see the compose output above": when the grant starts a waiter, that output goes to another process, and the session's nudge carried the dead pointer (SW-861).
- 740bdaa: `feature up` leaves the waiting queue and clears `waiting.json` once its containers start. An admit that returned early (Docker unreadable, or a zero-cost start) left both, so the hook kept saying "queued" over a running feature (SW-863).
- ddc7d5f: The services `pr gate` and `pr open` start now share one 30-minute wait for room in the budget, keeping their queue place, instead of 10 minutes each that ended by dropping the place (SW-869).
- 7c27198: The grant pass no longer stops a parked `--service` waiter's own running containers: with no wait it could not park again, so the workspace was left with nothing running and no queue place. Any other way a parked waiter leaves the queue now tells its session why (SW-873).

## 0.95.2

### Patch Changes

- 27d6925: Autonomous workspaces narrow two CLI rules that reached past the workspace. `werkmeister pr:*` becomes `pr gate|open|status|new|adopt`, so `pr watch` (whose `--install` writes a launchd job) asks. `workspace init:*`/`init-workspace:*` become the bare form plus `--refresh-issue`, `--prune-context` and `--labels focus`, so `--feature <other>`, `--repos`, `--force` and `--autonomous` ask. Autonomous mode also denies Edit on `.env*`, `.werkmeister/workspace.yml`, `.werkmeister/claude-permissions.json` and `.werkmeister/token`, which the next wake's rules are read from (SW-625).
- cf3f368: Autonomous workspaces no longer pre-approve `Bash(git:*)`. They get an allow-list of the subcommands a run uses (status, diff, log, show, add, commit, restore, branch, rev-parse, ls-files, merge-base, rev-list, switch, checkout, symbolic-ref, `worktree list`), bare or as `git -C <repo>` for the workspace's own repos only, plus exact `fetch`, `fetch origin`, `fetch origin main`, `remote -v`, `remote get-url origin` and `rebase origin/main`/`--continue`/`--abort`. `grep` (whose pager option git also takes as `-lO` or `--open`), `rebase -x`, `bisect run`, `submodule foreach`, `difftool`, `push`, `init`, `clone`, `stash` and `-C <another workspace>` now ask; `--output` and `--no-index` (which write and read any path) and Edit on any `.git/` are denied (SW-626).
- 7fccb55: Rerunning `werkmeister workspace init` on an existing workspace now commits the regenerated contracts (CLAUDE.md, CONTEXT.md, `_shared/`, each stage's CONTEXT.md) on the record branch as their own commit, `chore: regenerate workspace contracts`, so they no longer ride along with the agent's next commit. Stage outputs and notes are left alone. A live session gets a nudge to re-read its contracts (SW-760).
- a8c988f: Run limits now allow `werkmeister issue create --relates <ticket>` for follow-ups a run finds, and `werkmeister feature up` when the exercise or a measurement needs the container, not only the gate. An autonomous workspace gets the matching allow rule, `issue create --relates <its issue>`, so a headless run files without a prompt; in an autonomous workspace `issue create` files only in its own issue's project and posts only a `--body-file` inside the workspace (no stdin, no path out of it) (SW-815).
- c8901fa: The reproduce contract's permission-rule step now also asks for a `git grep -F` of the exact old rule text across the whole repo, tests and `apps/` included, with each hit listed as a site the fix must update (SW-820).
- f643c98: Autonomous workspaces no longer pre-approve starting or restarting a service whose mounts give it the docker socket, the werkmeister home, the workspaces or repos root (or a parent), another workspace or a checkout under those roots (`feature up --service <svc>`, `docker restart <feature>-<svc>`), nor a whole-feature `feature up`/`restart` while such a service is selected: its `command:` often runs a package script the agent can edit. A new registry field, `unattended_start: <reason>`, keeps the rules for a service shown to run no such script. Only the machine registry's value counts, and only while the branch's fragment leaves the service's `command`, `image`, `build`, `entrypoint`, `archetype`, mounts and `environment` as the registry has them (SW-854).
- 0a604fa: Autonomous workspaces no longer pre-approve `werkmeister feature test|logs|services <feature>:*`. The prefix let an agent run `feature test <feature> -w <other> --scaffold`, which writes another workspace, and `feature test <feature> -- --config=<file>`, which runs any JS through Playwright. `feature services <feature>` and `feature logs <feature>` (with or without one of the workspace's own services) are now exact, plus their pre-SW-186 spellings. `feature test` has no rule and asks: even exact, it runs the workspace's own `playwright.config.*`, which the agent can write, with the real HOME. The threat model now records the `host.docker.internal` probe: a container has no network route to Docker, but it does reach the werkmeister daemon with its workspace's token (SW-855).
- ca7c8d2: `werkmeister-context.md` § Test commands now counts the mounts a service gets from the branch's own `.werkmeister/services.yaml` and the workspace's `dev_links`, as the allow rules already did. A service whose only `~/.werkmeister` or docker-socket mount comes from `dev_links` now prints its test under `with-temp-home` instead of a bare `docker exec` (SW-872).

## 0.95.1

### Patch Changes

- f9c23df: werkmeister-core's test runner takes `COVERAGE=1` (and `pnpm run test:coverage`, which builds with source maps first): Node's built-in coverage, with lcov reports mapped back to `src/` in `$COVERAGE_DIR` (default `coverage/`). Off by default; the README's "Test coverage" section has the caveats (SW-756).
- 54c43fa: `with-fixture-workspace --gate` takes `--pr-line '<key>: <value>'` (repeatable), written into the seeded PR file as is, so a test can seed an unquoted value that `--pr-field` would quote, e.g. `--pr-line 'skip_release: no changeset: test-only'`, which the gate refuses with "Quote values that contain a colon". The keys are `--pr-field`'s but `status` (`--pr-field status=` already writes that line as is); one line, and it needs `--gate` (exit 2 otherwise). In-process fixtures take `prLines` (SW-851). Rerun `werkmeister workspace init` to regenerate the script's usage line.

## 0.95.0

### Minor Changes

- 8ce9825: SW-717: `werkmeister pr push [repo]` force-pushes an open PR's rebased branch with `--force-with-lease` on `origin/<branch>`, so a session finishes rule 5's conflict fix without the person. It refuses anything but the workspace's own checked-out branch, a dirty tree, a merge from the base, or a lease origin no longer matches. ICM workspaces pre-approve it; rule 5 and the conflict wake message name it. SDK: `pushPrs`.
- 6b0433e: SW-795: `werkmeister workspace abandon "<reason>"` (and the `close-out` MCP tool with `abandon`) now moves a Jira issue to Done instead of leaving it In Progress, so an abandoned ticket leaves the queue. The comment reads `Abandoned, not shipped: <reason>` and names the branch that holds `postmortem.md`. `--keep-open` (MCP `keep_open`) puts the issue back as To Do instead, for work parked to retry later. Set `issue_statuses.abandoned: null` to keep the old comment-only behaviour.

## 0.94.4

### Patch Changes

- e5bfa35: The fixture's config.yaml sits at its temp HOME's `~/.werkmeister/config.yaml`, and `machine migrate` runs when `*_CONFIG_FILE` names that default path, so `with-fixture-workspace machine migrate` works (SW-581).
- 2a8f495: `with-temp-home` takes `--cwd <dir>` (after `--no-wait`) and runs its command there, whatever the shell's cwd; in the werkmeister container the same worktree maps to `/app`. The test commands in `werkmeister-context.md` and their allow rules now pass `--cwd <ws>/<repo>`, so they work from the workspace root too, still with no `cd` (SW-652). Rerun `werkmeister workspace init` to regenerate the file; `werkmeister machine migrate` refreshes the rules and the wrapper.
- 2775cec: The core, CLI and MCP test entries refuse to start when HOME holds the real `~/.werkmeister` and is not `with-temp-home`'s temp HOME, which every version of the wrapper marks by setting TMPDIR to it (SW-662).
- 47cd1d8: Tests only: `up_exit.test.ts` drops an inherited `WERKMEISTER_ROOT`, and the `waitForSetupLoad` tests restore `WERKMEISTER_NO_WAIT` (SW-671).
- eb7da8b: `werkmeister internal wait-load` decides exit 75 from the wait's structured result (`spent`, `note`), not by parsing its note (SW-716).
- 46c84f0: `with-temp-home` pins the daemon at `http://127.0.0.1:65535`, which is refused like a stopped daemon unless a test listener was handed that port (port 1 was rejected by fetch as a bad port), with a 500 ms retry (SW-743).
- 1f15a0f: Tests only: `daemon-client.test.mjs` no longer fails under a no-match `--test-name-pattern`, and a `test:no-match` check runs in CI (SW-816).
- a0625a5: `with-fixture-workspace --stale-compose` (with `--fragment-change`) inits the workspace before the branch's fragment lands, so `pr gate` starts the service from `compose.gate.yml`; in-process fixtures get `staleCompose` and `applyFragmentChange()` (SW-817).
- e65468d: Tests only: a guard test fails when a file in `shared-process.list` is missing or touches shared process state (SW-826).

## 0.94.3

### Patch Changes

- 31dd7fd: Shared infra made from an old checkout path is detected. A container made from another checkout's compose file is named, with `werkmeister infra up` as the fix, by `feature up`, `infra proxy-reload`, `feature status` and `infra status`. `infra up` now recreates those containers too, including one whose only drift is the files it was made from. Caddy counts as unhealthy when its `/__werkmeister` picker page is missing from its mount, which used to 404 on every routed host.
- 879f709: `feature stop --via-daemon` (the SessionEnd auto-stop) calls the daemon even when the CLI can't find its own daemon build for the build header. The lookup failure used to throw before the request, and the error was dropped, so the stop did nothing and exited 0. It now sends no header, and any daemon error other than "not running" is printed.

## 0.94.2

### Patch Changes

- 2896765: Two repos in one workspace that use the same `node_modules_volume` name now get `<repo>-<name>` volumes instead of sharing one; a workspace with one such repo keeps its volume. `clean` recognises the scoped names.
- 444af37: When the branch is behind `origin/<base>`, the `pr gate` base row names the files base changed that the branch also touches, with "rebase, recheck the spec and tests that name them, rerun". The row's pass or fail is unchanged.
- 598dbde: `workspace new` with no free slot prints the next step once: init's "container step did not run" banner is dropped when create called it; the slot warning and the "Workspace created at …" line stay.
- 633fcce: `workspace new` no longer takes services from a command or log quoted in the issue: it ignores code blocks, indented lines and command-shaped `{{…}}`/backtick spans, maps a named code path (`packages/werkmeister-core/src`) to its service, and reads the starting prompt only when the issue names none.
- 4aa1aad: `pr adopt` over an approved PR file that was never opened fills in its url, merge sha and status and keeps its body, instead of writing a follow-up file.
- 2bcf30b: Templates and workspace skills are read from the checkout the code runs from when `WERKMEISTER_ROOT` is only config.yaml's `paths.werkmeister_root` (the value env.sh exports into every shell), so a workspace worktree's build renders its own templates. The daemon, Caddy and shared-infra paths still follow `WERKMEISTER_ROOT`, and any other value still wins everywhere.

## 0.94.1

### Patch Changes

- 03c1389: Generated `.werkmeister/pr-rules.md` no longer names Changesets outside the two places that explain changesets-only behaviour: the release-bot example, the merged-PR release note and the quoted `skip_release` example now say "release entry". The repo-agnostic test now checks every markdown file `workspace init` writes (skills, `_shared/`, `CLAUDE.md`), not only the stage contracts.
- 448cb50: `werkmeister-context.md` § Test commands now prints the test of a container that holds the real `~/.werkmeister` or the docker socket, and mounts the workspace folder at its host path, under the temp HOME: `docker exec -w /app <container> <ws>/.werkmeister/bin/with-temp-home --no-wait sh -c '…'`, as its Validation text requires. Other containers (a docker.sock-only one cannot see `<ws>/.werkmeister/bin`) keep the bare `docker exec` line, and the allow rules are unchanged. Rerun `werkmeister workspace init` to regenerate the file.
- db0280e: The implement stage contracts name one way to serve a static HTML page for a browser check (the Chrome tool refuses `file://`): `python3 -I -u -m http.server 0 -b 127.0.0.1 -d <dir>` as a background job, stopped by its task ID, recorded in `exercise.md` as the method.
- 8223702: The implement stage contracts say the Chrome window does not size below 477 px, and check a narrower width (e.g. 375 px) in a same-origin iframe built with the JS tool: a screenshot plus `scrollWidth === clientWidth` inside the frame.

## 0.94.0

## 0.93.12

### Patch Changes

- 034f5e5: `machine migrate` now rewrites a workspace's `with-temp-home` wrapper whenever it differs from the one this CLI writes, even when the workspace's hooks and permission rules are already current. `machine migrate --check` reports such a workspace as stale (SW-416).
- d8d8593: `machine config --write`, `machine setup` and `machine migrate` now refuse to write the machine config or `env.sh` from inside any container, even with `WERKMEISTER_FEATURE` unset, the same way compose generation has refused since SW-554. The two guards are now one, `refuseInsideContainer`, and `WERKMEISTER_CONFIG_FILE` still lets a scratch run write (SW-572).
- 28242eb: `WERKMEISTER_CONFIG_FILE` now moves all of werkmeister's state with the config: locks, reconcile state, the issue cache, the daemon's `mcp-token`, its pid and log files, workspace tokens, VS Code terminal pid files and the legacy `slots.json`. Before, these stayed in the real `~/.werkmeister`. A process with a relocated config therefore no longer touches the real home. With the variable unset, every path is the same as before (SW-622).
- 23a4c40: Once `machine setup` has run on a fresh install, `machine setup --check` no longer fails with "no standards tree". When `overrides.standards_dir` is unset, the standards tree now defaults to `~/.werkmeister/standards`, which `machine setup` creates with a README describing the module layout and never overwrites; before that first run, `--check` names the folder it would create. The old default pointed inside the package, at a folder it never shipped. The "Claude Code standards access" step now offers that folder on the first run too, instead of skipping. A configured `overrides.standards_dir` is unchanged, and setup never creates it (SW-640).
- 15e1b2a: `generate-certs.sh` now pins its own locale (`LC_ALL=C`; every value it handles is an ASCII hostname), so the certificate step of `machine setup` no longer depends on the caller's locale. When the script fails, it prints the line that failed and its exit code, and setup's step points at that line instead of reporting only the exit code (SW-642).
- a962638: `machine setup` no longer installs the ponytail plugin on every machine. Like superpowers, it is now an optional plugin, and the wizard asks about each optional plugin separately. A machine that already has ponytail keeps it, setup keeps it current, and `machine setup --check` does not report it either way (SW-643).

## 0.93.11

### Patch Changes

- cbf52b7: The waiting queue no longer drops a queued feature without telling its session. When the grant's start fails after admission (a failed `compose up`, for example), the session's waiting state is cleared and it is told to rerun `werkmeister feature up`. A waiter whose slot lease is gone is started from its workspace instead of being dequeued (SW-848).

## 0.93.10

### Patch Changes

- 5db8d8a: Autonomous workspaces no longer pre-approve `werkmeister feature up --service:*` or `feature up <feature> --service:*`, which let an agent start another workspace's service (`feature up --service x <other>`, or `-w <path>`). Both forms are now allowed exactly, once for each of the workspace's own services (SW-843).
- 2e91d10: A service whose volumes mount the docker socket or the werkmeister home (or a parent of either) no longer gets a pre-approved `docker exec <feature>-<svc> sh -c '<test>'` rule: its test code would run with the host's docker and the real `~/.werkmeister`. Those runs ask; `werkmeister pr gate` still runs them (SW-845).

## 0.93.9

## 0.93.8

### Patch Changes

- a04b961: PR file: the generated `pr-rules.md` template quotes `reason`, `skip_*` and `hold` and says to quote free-text values, and the "PR file needs YAML frontmatter" error now says to quote values that contain a colon (SW-731).

## 0.93.7

### Patch Changes

- 9acbfa4: ICM implement and fix contracts: `exercise.md` and `fix.md` record the `pr gate --tests` result for each service it tested, not only its exit code (SW-126).
- c021238: ICM exercise steps and `werkmeister-context.md` § How to validate: a check only the person can run on the host goes in a script that logs beside itself, run with one `! sh <absolute path>` line; never commands copied out of the transcript (SW-746).
- a4dca52: ICM contracts: the review subagent runs in the foreground when nothing else is pending; a background review, test or gate job quiet for 10 minutes is stopped and relaunched once, then the person is told (SW-764).
- 7e12dc2: ICM research contract: tool-behaviour probes run in the service's container (a host scratch probe is marked and re-checked there). `werkmeister-context.md` § Test commands names each registry cache as a volume every workspace shares, never to delete from (SW-765).
- c5fc023: ICM propose and spike findings contracts: before filing 3 or more follow-up tickets, ask the person which epic or label they go under, then file each with it (SW-793).
- a513328: ICM research contract: markdown a change adds or moves into a repo goes through the repo's lint command (its docs checks) before the spec fixes its text, and the spec promises a byte-for-byte copy only when that run passed (SW-810).
- 8a42a42: ICM bugfix reproduce contract: loads the active `testing`, `engineering` and `comments` standards rows and names any rule that already prescribes the proposed fix (SW-837). A stage's `standards` can now name rows.

## 0.93.6

### Patch Changes

- 4db8b7b: SW-665: `pr gate` tests every service again when a branch changes an `infrastructure:` or `caches:` entry in the repo's own `.werkmeister/services.yaml` (`every service: … infrastructure: <name>`); since SW-573 such a change touched no service and ran no tests.
- cccc0ce: SW-721: the container test line in `werkmeister-context.md` and its allow rule escape a `'` in the test or lint command (`'\''`), so both run the registered command instead of a different word split.
- 44c12ab: SW-809: `with-fixture-workspace --queue <feature>:<waitedMin>[:<service>,...]` (and `withFixtureWorkspace({ queue })`) seeds a waiter's workspace, compose.yml, lease and `waiting.json`, not only its name, so a starved, whole-feature or service queue head runs through the built CLI. `--queue` now repeats; a bare name still seeds only the name.
- df3c3d0: SW-825: the generated propose-stage contract says to start the release check's container with `werkmeister feature up --service <name>` first, since an earlier `pr gate --tests` stopped the containers it started.
- 5f85455: SW-829: `pr gate` (and so `pr open`) adds a `group` row to a grouped workspace's gate. It warns about each `group:` member whose key is in no commit subject in `origin/<base>..HEAD`, since that member would ship as Done with the PR, and prints the fix: remove it from `group:` and move it back to To Do with `werkmeister issue update <KEY> --status "To Do" --comment …`.
- 166fb6d: SW-831: when preemption fails to stop a victim and some of its containers still run, the victim is no longer queued, so its agent's container and test commands are not held over live containers. The start that asked still waits at the head of the queue. A victim with nothing left running is queued to come back, as before.
- 855cb69: SW-832: while a workspace waits for capacity, the hook now also holds the MCP `test` tool and `workspace-pr` with `gate` or `open`, as it holds their Bash forms. `workspace-pr` `status` still runs.
- 6ff3082: SW-833: `runWorkspaceAction` takes an optional `{ byPerson }` that says a person, not an agent, asked for an `up`. The workspaces pane's Up passes `byPerson: true`, so a person's Up on a full machine can stop agents' features instead of queueing behind them, in a workspace that is not autonomous. An autonomous workspace's Up still queues as an agent's. Before this, the pane ran inside Claude Code and inherited `CLAUDECODE=1`, so its Up always counted as an agent's start.
- b6108f6: SW-840: when a workspace is started from the waiting queue and some of its containers are still stopped, the message that resumes its session now names each one and the command that starts it (`werkmeister feature up --service <name>`). Before this, it said the containers were up. Preemption stops on-demand containers too, and the grant's `up` starts only the default set.

## 0.93.5

### Patch Changes

- 38cc8e9: SW-761: two SDK contract fixes. `getFormSchema()`'s `schema` is now typed as the form's JSON Schema (`properties`, `required`), so `validateFormData(await getFormSchema(), data)` type-checks without a cast; every old read still compiles. A provisioning failure from `createWorkspace({ live: true })` is now a `WorkspaceError` (its class stays `WorkspaceInitError`, its `code` becomes `WORKSPACE`), so catching `WorkspaceError` catches it.
- bae9fc9: SW-762: every page of the SDK reference now has SDK-user docs and a type-checked example: the 127 exports SDK parity added (functions, interfaces, type aliases and `WORKSPACE_ACTIONS`) are rewritten for SDK users (what each does, returns and throws, in-process or daemon) with a `werkmeister-core/sdk` example. Several docs now match their code where they did not: `parseNote` returns the note with empty frontmatter on a bad header, `fetchIssueCard` returns `{ ref, url }` on a failed fetch, `infraDown`/`infraStop`/`infraRestart` log a failure instead of throwing, and `InfraStatus` reports unhealthy services separately.
- aa8f406: SW-770: SDK docs link `SandboxError` and `WorkspaceError` in `@throws` again instead of showing them as plain code. `docs:links` now resolves a `{@link Name}` the SDK exports, so `@throws {@link SandboxError}` passes both `docs:links` and `docs:sdk` in any source file.
- 454dbe9: SW-794: the SDK docs' `@example` code is formatted like the rest of the repo (biome: 2 spaces, 100 columns). `pnpm run format:examples` formats every `@example` block in werkmeister-core's sources, and `docs:sdk` fails on one it would change; a block biome cannot parse is left as written.

## 0.93.4

### Patch Changes

- bf11837: PR rules (SW-661): rule 3's background-job recipe now covers `pr gate` and `pr gate --tests` too (`werkmeister pr gate --tests > <workspace>/.werkmeister/gate-run.log 2>&1`, kept on the record branch with the other `gate-*.log`), and the ICM stage contracts and `pr` help point to it instead of saying "detached", so a full gate no longer gets cut off by a 10-minute foreground tool call.
- c3f8ad3: `pr gate` (SW-724): the fragment and lockfile base lookups, and `--tests`' diff, share one `git merge-base` per gate run instead of running it once each.
- 8c6679c: `pr gate` / `pr open` (SW-734): a service the PR file's `skip_tests` names is no longer started, from `compose.gate.yml` or as the lint/release container, so the gate no longer waits for capacity for it or its install. The lint/release container is another repo service when one exists. The capacity-wait line now says that stopping the command ends the wait, and that the gate starts no `skip_tests` service.
- acd29ef: `pr gate` / `pr open` (SW-739): a test row killed with exit 137 under host load is run once more, after the host-load wait `with-temp-home` uses, and its row says it was retried. It fails only if the retry fails too.
- c0adef6: `pr gate` / `pr open` (SW-744): a test row whose only error is vitest's worker RPC timeout (`Timeout calling "onTaskUpdate"`, a worker blocked past vitest's fixed 60 s under host load) is run once more after the host-load wait, like an exit 137, and its row says it was retried. A real failure beside it (a failed test, a type error) still fails with no retry. The CLI's own tests start the bundled CLI and scripts asynchronously, so they no longer block a worker that long.

## 0.93.3

### Patch Changes

- c9fb647: SW-773: usage costs price the current models (Claude Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2), so `usage.json` and the `workspace-usage` tool no longer show a null cost for every run. `~/.werkmeister/model-pricing.yaml` now overrides the built-in rates instead of replacing them, so a file seeded before a model shipped still prices it with no edit. A model with no rate is reported once instead of silently. The built-in and newly seeded rates for Claude Opus 4.8 and Sonnet 5 move to their published prices ($5/$25 and $2/$10). An existing `model-pricing.yaml` keeps its own older rows for those two models (15/75 and 3/15), and those still win. Delete those rows, or the whole file, to use the new rates.
- 058117c: SW-774: close-out's `usage.json` and `usage.md` no longer show negative stage minutes. A stage now ends at the earlier of the record-branch commit that first added a file to its `output/` (`.gitkeep` excluded) and its oldest output file, so stages committed together keep their own times. Before, it ended at its newest output file, so a later edit to an earlier stage made the next stage's duration negative.

## 0.93.2

### Patch Changes

- be37df0: Capacity queue (SW-682): a queued feature that can no longer fit the budget (queued before `budget.*` was lowered, or its compose grew) is dropped from the queue during a grant, and its session is told why with the NEVER_FITS message. The waiters behind it still start.
- b559753: Capacity queue (SW-686): containers a `--service` or gate start stopped while it waited for capacity now come back through `docker compose up --wait`, in dependency order and with health conditions, instead of one `docker start` per container by name. If they don't all come back, the error names the containers still stopped.
- 6db2de7: Capacity queue (SW-701): a `feature up --service` start that waits its 10 minutes without room now keeps its queue place instead of leaving it. It still exits 75, but it stays queued with its first wait time; when room frees, the grant pass starts that service, reloads the proxy and tells the session to continue. A rerun keeps its place. A parked start never holds the room against later starts, so a start that can't fit can't stall the queue. Gate starts, and starts that stopped their own containers to wait, don't park.
- 4667dd1: Capacity hook (SW-713): a session is no longer held by "Waiting for capacity" after its feature has left the queue. The hook clears a leftover waiting file instead of denying every tool call, and `feature restart` of a queued feature takes it out of the queue, so its running containers no longer leave the session stuck.
- 35638b3: Capacity queue (SW-737): a queued feature is started when room frees, even with no stop to trigger it. One waiter whose start failed (low memory or host load, a missing compose file) ended the whole grant pass, so every 10-minute `pr watch` tick failed on it and nothing behind it started, on an idle host too. The pass now skips that waiter and keeps it queued. A `--service` or gate start now runs a grant after it starts, and a start that gives up waiting runs one for those still queued.
- e417971: Capacity queue (SW-738): an agent's `feature up` in a person's workspace no longer starts as the person, so it can't stop another workspace's working containers. A start whose preemption fails to stop a container now puts that feature back in the queue to come back, and waits at the head of the queue itself, instead of leaving the other feature down and its own start not started.
- 6d6fb25: Capacity queue (SW-745): a running `pr gate` / `pr open` is never preempted. The gate marked itself busy only when it started a container or ran a row, so a test row longer than `idle_stop_minutes` read as not busy, and a queued start could stop its containers mid-run (exit 137, reported as test failures). The gate now refreshes that mark every minute while it runs. With `idle_stop_minutes: 0` a gate also counts as busy.
- c8669ea: Capacity queue (SW-763): the "waiting for capacity" and exit-75 messages now say what the start needs against what is free in the budget (`this start needs 4 CPUs, 1.0 GiB; free 3 CPUs, 5.8 GiB of the budget's 8 CPUs, 6.8 GiB`), so a request too big for the host reads apart from a busy one and can be retried with `--service`. The wake on an idle host comes from the `pr watch` grant pass, which SW-737 made work.
- b8d3c7b: Capacity hook (SW-768): while a workspace waits for capacity, its session is held only for commands that need containers or the CPUs (`docker`, `pnpm`/`npm`/`node` and other test runners, `with-temp-home`, `feature up`/`restart`, `pr gate`/`pr open`). Edits, reads, git on the record, `werkmeister feature stop` and prompts go through, so a person's approval can still be written and committed while queued. A paused workspace still holds everything.

## 0.93.1

### Patch Changes

- cde5d85: SW-799: `with-temp-home` exports `TMPDIR` as its temp dir, so scratch a wrapped command makes in `os.tmpdir()` (the scripts tests' `mkdtemp` dirs) is removed on exit instead of piling up in the host's temp folder.

## 0.93.0

## 0.92.2

## 0.92.1

## 0.92.0

### Patch Changes

- b5f6186: Capacity queue (SW-729): a queued whole-feature head that would fit no longer holds every start behind it. Only another feature stopping starts that head, and room can free without one (a timed-out gate's stop, a Docker restart), so on an idle host starts waited 10 minutes and exited 75 again and again. The exit-75 message now says how long the head has really waited, the same figure `budget status` shows, instead of always "5 min".
- 9661069: SW-736: `04_propose` step 2 now runs the release check after the commit. A check that compares the branch with its base in git history (such as `changeset status --since`) does not see an uncommitted release entry.
- b5dd7d4: SW-771: the person approves the PR file in every run. An autonomous `04_propose` self-check now asks for the approval through the question tool instead of setting `status: approved` itself, and `pr-rules.md` and the stop points say so.
- 4218982: SW-796: a CPU or wall-time number that a decision or acceptance criterion rests on now has to come from paired, alternating A/B runs (at least 3 each) through `with-temp-home` with its load wait on, never a single run or `--no-wait`, with every run's numbers and the host load recorded. The rule is in the feature research stage (step 3) and in every stage that writes `exercise.md`.
- e39e4ef: SW-801: in an autonomous run, a question no option settles (none meets the acceptance criteria, or the issue says to ask the person) stays `status: proposed` and stops the run for the person. The agent never flips a question it has put to the person. The rule is in the stage self-checks and the brief's "Nobody is asked" line.

## 0.91.5

### Patch Changes

- 4ea7192: SW-789: the feature pipeline's research contract (step 3) now tells a gate-, test- or build-speed ticket to sample the container cgroup `cpu.stat` `usage_usec` every 5 s across a cold run and report cores in use per phase before naming a critical path or lever. If the run holds all its CPUs, only a CPU cut shortens it, and the decision says so.

## 0.91.4

### Patch Changes

- 2a3fff3: SW-636: the test commands `werkmeister-context.md` prints, and the allow rules that match them, now run the repo's `lint:` before the test command (`<lint> && <test>`), not after it. A format error now fails within seconds instead of after the full test run: in the werkmeister repo, about 7 s rather than turbo's ~6 minutes. A repo with no `lint:` gets the same lines as before.

## 0.91.3

### Patch Changes

- 348a734: SDK reference rewritten for people building on `werkmeister-core/sdk`. The 45 longest-standing exports now say what they do, what they return and throw, and whether they need the daemon, each with an example that imports from `werkmeister-core/sdk`. A test type-checks every example against the built SDK. The exports added for SDK parity get the same treatment in a follow-up. No API change.

## 0.91.2

### Patch Changes

- 45e13a0: The `feature up` compose timeout (20 minutes) can be set on its own with `WERKMEISTER_UP_TIMEOUT_S`, a test-only setting. `up_exit.test.ts` uses it to time `up` out in 2 s and no longer shrinks every docker call with `WERKMEISTER_TIMEOUT_SCALE`, so the file runs in about 5 s instead of about 22 s.

## 0.91.1

## 0.91.0

### Minor Changes

- daa9bd0: **Breaking (SDK):** `up` on `werkmeister-core/sdk` is now `infraUp`. It always started the shared infrastructure, not a workspace. Replace `up()` with `infraUp()`. A workspace's own stack is `runWorkspaceAction(name, "up")`. The Workspaces pane's Connect button works with either core version once the plugin is updated; an older plugin on this CLI fails Connect with `core.up is not a function` until it updates.

  The SDK now covers everything the MCP server and CLI offer (SW-748): `infraDown`, `infraStop`, `infraRestart`, `infraHealth` and `connectK8s`; `WorkspaceAction` and `WORKSPACE_ACTIONS`; and the functions behind every MCP tool and CLI command, with their argument and result types. `docs/sdk-parity.md` maps each one. The SDK reference adds a Lifecycle section and every `callTool` tool name with its arguments.

## 0.90.6

### Patch Changes

- fa318f9: Faster starts and prompt exits. `dockerode` (about 300 modules, ~0.2 s of CPU) loads on the first Docker call instead of at start, so a command that never reaches the Engine no longer pays for it. A command that is not installed (a missing `gh`, say) no longer holds the process open for its whole timeout after failing. The MCP proxy exits when its client closes stdin, instead of waiting two seconds to be signalled.

## 0.90.5

### Patch Changes

- c1088f8: The fixture's fake `gh` and `docker` (`with-fixture-workspace`, `withFixtureWorkspace`, `withFakeGh`) are POSIX shell scripts that read their world from plain files, not Node scripts reading `world.json`. A call took ~100 ms to start Node; a fixture flow makes dozens, so the fixture-workspace tests run up to 2x faster. Their output, exit codes and call logs are unchanged.

## 0.90.4

## 0.90.3

### Patch Changes

- 4941f67: `with-fixture-workspace` takes `--running <file>` and `--queue <feature>[,<feature>]...`, so a capacity wait runs through the built CLI. Each `--running` line (`feature<TAB>workspace<TAB>startedAt<TAB>memoryBytes<TAB>nanoCpus`) is a container the fixture's fake `docker ps -q` / `docker inspect` show the scheduler as running; the workspace is a folder name created empty in the fixture, so the holder is a person's and never preempted. `--queue` seeds `scheduler/queue.json`. With `--config` `budget: { cpus: 6 }` and a 6-CPU holder, `feature up` exits 75 naming the holder, and `budget status` lists it under Running. `withFixtureWorkspace` takes the same as `containers` and `queue`.
- b61338b: `with-fixture-workspace` and `withFixtureWorkspace` point the dead daemon address (`WERKMEISTER_HOST`) at a port just bound and closed, instead of `127.0.0.1:1`, which fetch rejects as a "bad port" (a TypeError with no `cause.code`) before connecting. A fixture run now sees a refused connection (`ECONNREFUSED`), as with a real stopped daemon, so the refused, restart and fallback paths can be exercised through the fixture.

## 0.90.2

### Patch Changes

- 592f35a: `@anthropic-ai/claude-agent-sdk` is now an optional peer dependency of werkmeister-core, so `npm i werkmeister-core` no longer installs it or its ~240 MB `claude-agent-sdk-<platform>` binary. Only the `ask` helpers (refine, issue distillation, the Jira MCP fallback) load it; without it, `askOrThrow` fails with "Asking Claude needs the Claude Agent SDK, which is not installed" and the install command, and `ask`/`askJson` return null as for any other failure. Install it beside core to use them. The `werkmeister` CLI still depends on it.
- 9eef5be: An npm-installed werkmeister-core finds the CLI package without `WERKMEISTER_ROOT`. When no werkmeister checkout sits above core, `sandboxRoot()` (and with it `infraRoot()` and every function that starts or creates things, such as `up` and `createWorkspace`) and the CLI-wrapper lookup follow the `werkmeister` on PATH to its package, e.g. `$(npm root -g)/werkmeister`. A `werkmeister` on PATH whose nearest `package.json` is not named `werkmeister` is skipped. `WERKMEISTER_ROOT` still overrides, and a checkout still wins over the global install.

  The lookup follows symlinked bins (npm global installs, `npm link`), not pnpm's shell-script shims; set `WERKMEISTER_ROOT` there. Anything that resolves the CLI wrapper through core without `WERKMEISTER_ROOT`, such as the VS Code extension and the dashboard, now also falls back to the `werkmeister` on PATH before `~/.local/bin/werkmeister`, where it used to stop with an error.

## 0.90.1

### Patch Changes

- c08040c: A starved queue head no longer deadlocks with the feature it waits on (SW-699). A services start from a feature whose gate is running (its lease is busy) now starts past a queue head that holds the line, when it fits: it is how that gate ends and frees the room the head waits for. Before, a head waiting on a busy gate's lease and that gate's own request for one more service each waited on the other until someone stopped a container by hand.

## 0.90.0

## 0.89.3

### Patch Changes

- 857fbb4: `werkmeister pr gate` and `pr open` no longer test every service when the diff touches `pnpm-lock.yaml`. The gate compares the worktree's lockfile with the one at the diff's base and touches only the services at the `importers:` entries that differ, mapped through `path_mappings` like a file under that importer. The `tests` row says so (`lockfile: pnpm-lock.yaml changes importers <path> → <svc>`). A change to the root importer `.`, to an importer no mapping covers, to an existing `packages:`/`snapshots:` entry, or to a top-level setting (`overrides`, `settings`, …) still tests every service, and so does a lockfile with no copy on the base.

  `with-fixture-workspace` takes `--change-base <file>` and `--change-branch <file>` (with `--change`), which give the changed file real text on main and on the branch, e.g. two lockfile copies.

## 0.89.2

### Patch Changes

- fedb19b: The ICM bug-fix exercise stage (after the review's fixes) and the feature and refactor implement stages (after a fix to the post-exercise review) rerun `werkmeister pr gate --tests` instead of one service's test command. These edits come after the gate's run, and the gate retests every service the diff touches, so a docs fix no longer skips docs-site's tests and fails the first `pr open`.
- 5e724a6: The ICM research and reproduce stages say that when a change adds or widens an input to a pre-approved command (an allow rule, or a wrapper one covers), the decision defaults to an allowlist of accepted values and lists what each can reach (files, env vars, network addresses, processes); a blocklist needs a stated reason.
- b811b93: `werkmeister-context.md` § Test commands prints each running service's `docker exec` test line with the repo's `lint:` appended (`… sh -c '<test> && <lint>'`), as the host test line already does. An implement stage that runs its tests in the container now catches a `docs:check` or format failure there, not first at `werkmeister pr gate`. The lint-tailed line is not pre-approved, since a service container can hold the Docker socket and the real `~/.werkmeister`: Claude Code asks before each run.
- 69877d8: Every ICM stage that exercises a change says that a filter, workaround or special case the exercise needs before the change passes is a finding: a `FAIL` row in `exercise.md` until the code is fixed, or until the row says why it reflects real use rather than a defect.
- 62dca50: The ICM research and reproduce stages name, before a recommended answer or proposed fix is written, how each acceptance criterion's stated verification runs on that design (which command, which platform or container), and turn a criterion whose verification cannot reach the design into an open question.

## 0.89.1

## 0.89.0

### Minor Changes

- 93442fd: Publish `werkmeister-core` to npm. Its `werkmeister-core/sdk` entry point is the public SDK and follows semver; every other entry point is internal. Versions stay in lockstep with the CLI.

## 0.88.2

## 0.88.1

## 0.88.0

### Minor Changes

- 77b4b48: SW-675, SW-668: a wave of workspaces on a small budget no longer deadlocks on the capacity queue, and capacity waits no longer stop for a person.

  - Backfill: a start that fits goes ahead of a queue head that doesn't. It stops passing once the head is a gate's start or has waited 5 minutes. Gate starts queue ahead of plain `feature up`s.
  - In an autonomous workspace, a `--service` or gate start that has to wait while its feature already runs containers stops them first. Nothing is held while it waits, and it starts them again with the new service. Two gates each holding werkmeister-core no longer wait on each other.
  - A plain `feature up` at the head of the queue may stop idle or waiting-on-a-person features after 5 minutes (`budget.preempt: false` still turns all preemption off).
  - The idle reaper stops a feature whose session has waited on a person's answer for `overrides.idle_stop_minutes`, but only while another feature waits for capacity.
  - Exit 75 means "no capacity yet, rerun": a queued `feature up` (it was 0), a `--service` start that waited 10 minutes (it was 1), and `pr gate` / `pr open` when every failure was a capacity wait (gate reads `retry later (no capacity)`). Scripts that treat any non-zero exit as failure now see a queued `feature up` as one. Each message lists who holds the budget, the head it waits behind, and whether a person is needed.
  - `budget status` lists each running feature's CPUs, memory, session state and running gate, and each waiter's need and wait, in admission order. `--json` adds `running` and `waiters`.

## 0.87.3

## 0.87.2

### Patch Changes

- 8a90281: SW-629: a start whose CPUs or memory alone are more than the whole scheduler budget fails at once with `NEVER_FITS`, naming the cost and the budget of the first resource over (`cost 5.0 CPUs > budget 4`) and the fix (raise the engine's CPUs or memory, or `budget.cpus` / `budget.memory` in `~/.werkmeister/config.yaml`, or start fewer services). Before, `feature up` queued it for good and the gate's service starts waited 10 minutes and failed `NO_CAPACITY`, though no preemption could ever make room.
- aa2e36e: SW-649: an autonomous workspace pre-approves the exact frozen install each of its repos' root lockfiles pins (pnpm, npm, yarn v1, yarn berry with `.yarnrc.yml`, uv) instead of always the fixed npm and pnpm pair. The lockfiles are read from the repo's checkout under `repos_root`, not the workspace's worktree, so a lockfile an agent writes grants nothing. A repo with none of these lockfiles gets no install rule.
- 238b387: SW-660: a workspace's allow rules now cover the test command exactly as werkmeister-context.md prints it, the repo's appended lint included. A test command of more than one command (an `&&` chain, a `{ …; }` group, `||`, `;`, a pipe) is printed and allowed as one exact `with-temp-home sh -c '…'` line, so every part runs under the temp HOME and the `{ …; }` rows are no longer a shell syntax error; the bare per-segment rules for the wrapped form are gone. One simple command keeps its `with-temp-home <cmd>:*` rule. `validate:` text still gets no rule. Existing workspaces pick the rules up on refresh or `werkmeister machine migrate`, and the headless wake passes the same list.

## 0.87.1

## 0.87.0

## 0.86.4

## 0.86.3

### Patch Changes

- dd1c412: The ICM bug-fix exercise stage collects each manual row's result before the review step, so the review's rerun of `exercise.md` cannot drop a recorded `MANUAL: not run` line.
- 7162800: The ICM research stage checks a recommended answer that rests on an external API, permission or platform behaviour live and read-only before it goes into `decisions.md`; when it cannot, the option text itself says `unverified`, so the person is asked with the word in front of them.
- 5d768ab: The ICM exercise step stops before any browser check when `werkmeister feature up` warns that a routed hostname does not resolve, and asks the person to run `werkmeister machine setup`. It never bypasses a certificate warning; a published-port fallback is recorded in `exercise.md` as a deviation only when the person says to skip setup.
- c06f99d: The ICM exercise stages require each manual-row question to state the URL to open, how to reach this workspace's copy (the `X-Feature` cookie or selector for a routed hostname, or the container's published port), and the visible before → after that means PASS, so the person is not left asking what to look for or checking another workspace's build.
- 44922a4: The ICM build stages (feature implement, bug-fix fix, refactor implement) start by fetching the base and listing the commits on it that touch the files `spec.md`, `repro.md` or `scope.md` changes, plus the status of any ticket a decided question names. A new commit or ticket change that bears on a decision stops the stage for the person before code is written.
- 5030975: The ICM plan stages (feature spec, bug-fix reproduce, refactor scope) say code changes stay uncommitted until the propose stage, so a spec plans the work and its checks, not commits. A grouped PR's contracts say the implement stage makes the per-ticket commits.

## 0.86.2

## 0.86.1

### Patch Changes

- e8f00dd: `werkmeister pr gate` and `pr open` no longer test every service when the diff touches the repo's own `.werkmeister/services.yaml`. The gate compares the branch's rendered fragment with the one on its base (both through the same registry merge) and touches only the services whose entries differ, so a changed `test:` runs that one service. The `tests` row says so (`fragment: .werkmeister/services.yaml changes <svc>`). A `repo:` key change, or a change to one of the repo's own `setup_services`, still tests every service, and so does a `path_mappings` / `no_service_paths` change that maps a file of the diff differently.
- ae543b5: `werkmeister pr gate` and `pr open` run the release check (`release_check`, e.g. `changeset status`) before lint and the test commands. A missing changeset fails the release row in seconds and the tests are not run. A running container gets its setup one-shot re-run first. With nothing running, the check uses the first container the tests would start, so a passing gate starts no extra container, unless that service starts from the branch's own settings (`compose.gate.yml`).

## 0.86.0

### Minor Changes

- c8c721b: A repo can declare `format:` in its `.werkmeister/services.yaml` `repo:` block, e.g. `pnpm exec biome check --write {files}`, `uv run ruff format {files}` or `./gradlew spotlessApply`. `werkmeister-context.md` lists it under "Repo commands", with `release_check` for a `ship: tag` repo. The ICM contracts and the generated `w9r-pr` skill no longer name biome, pnpm or changesets as a managed repo's commands. A repo with no `format:` gets no format step; the gate's `lint` still checks formatting.

## 0.85.7

## 0.85.6

### Patch Changes

- ee7e229: `.werkmeister/bin/with-fixture-workspace` now works inside a werkmeister container (`docker exec -w /app <container> <ws>/.werkmeister/bin/with-fixture-workspace …`): it runs the CLI at /app, where the container's node_modules is, instead of the host-path copy that failed `ERR_MODULE_NOT_FOUND: dockerode`. From a host checkout with no node_modules it exits 2 and names that form. Rerun `werkmeister workspace init` to regenerate the script.
- 1f39deb: `with-fixture-workspace --gate --pr-field status=<value>` sets the seeded PR file's `status:` line verbatim (one line, a `# note` included), so a fixture run can check how `pr gate` reads a status form, e.g. `"status=approved  # approved via check-in 2026-11-06"`.

## 0.85.5

### Patch Changes

- bb9398d: `werkmeister workspace abandon --help` has its own text, separate from `workspace close`. Help and error messages that pointed at Users guide sections now name the new Concepts, CLI reference, Configuration and Registry fragments pages.

## 0.85.4

## 0.85.3

### Patch Changes

- 531e140: SW-551: when `workspace init` (or `workspace new`) can't get a feature slot, it no longer reports plain success. It warns that the container step did not run and gives the next step: free a slot with `werkmeister feature down <feature>`, then rerun `werkmeister workspace init`. It also writes that notice to `.werkmeister/werkmeister-context.md`, so the agent sees it there too, and the next successful init replaces it with the container recipe. The MCP `init-workspace` tool result now includes `containers`.

## 0.85.2

## 0.85.1

## 0.85.0

## 0.84.0

### Minor Changes

- e84d3bb: SW-577: every workspace now records an explicit model, picked by tier. `--model` takes a tier (`small`, `mid`, `frontier`, `advanced_frontier`) or an explicit model; blank means `models.default_tier` (frontier). A tier resolves at create/init through `models:` in `~/.werkmeister/config.yaml`, merged over the built-ins (claude: haiku / sonnet / opus / claude-fable-5-1; opencode: the same as `anthropic/…`), and the resolved model goes to workspace.yml and `.claude/settings.json`, so changing the config affects new workspaces only. Codex has no built-ins: set `models.codex.<tier>`, or `workspace new` on a Codex workspace, and `workspace init` in one that records no model yet, fails naming the key. Run `werkmeister machine migrate` once to write the default model into existing workspaces that record none (only `model`: their rules and hooks are left as they are). `werkmeister machine config` prints the tiers; `workspace list` and the workspace card show each workspace's model.

## 0.83.5

## 0.83.4

## 0.83.3

### Patch Changes

- 7f0c186: SW-554: a compose regeneration (`feature up`, the pr gate's `startService`, `workspace init`, the gate's compose.gate.yml) run inside a container now refuses with `INSIDE_CONTAINER` instead of writing the container's `/app` paths into the host-read file, which made the install run an empty script and exit 0. Docker's `/.dockerenv` is the test, so unsetting `WERKMEISTER_FEATURE` no longer gets past it; a relocated `WERKMEISTER_CONFIG_FILE` (every test and fixture) still writes.

## 0.83.2

## 0.83.1

## 0.83.0

### Minor Changes

- 6255c49: SW-487: one workspace state model in werkmeister-core. `WorkspaceStatus.workspaceState` gives each workspace a phase, an activity (thinking, running a tool or tests, a background agent, queued for CPU, paused, containers starting, idle, session gone) and a needs-you list. Each item has what, since, action and source: questions, permissions, plans, stage gates, a dead session, run the postmortem, close it, crash loops and system notices, plus CI failed, conflict, changes requested and merge it from `getWorkspacePRs()`. Hooks now keep one record per session (`.werkmeister/sessions/<id>.json`), so sessions and subagents can't overwrite each other's ask, and a crashed session reads as gone after 30 minutes. The /workspaces pane lists every item with its time and action, and check-in reads the same model. Run `werkmeister machine migrate` to add the new Claude Code hook events to existing workspaces.

## 0.82.3

### Patch Changes

- 1b060f6: SW-421: when a workspace closes out (from the CLI, MCP or the pane), the VS Code extension closes the terminals it opened there within about 3 s of close-out finishing, and frees their pool slots. That covers the `claude <ws>` sessions, including the one that ran the close-out, and the pooled `werkmeister <ws>` ones. It shows a message naming the sessions it closed. A terminal you opened by hand is never touched, and a session whose folder was only moved stays open. Close-out's `/exit it` lines no longer list the sessions the extension closes, and still list every other terminal session in the folder.

## 0.82.2

## 0.82.1

### Patch Changes

- 272cd4f: Create prints an info line naming the services it took from the issue text, and a `services` value passed blank (`""` or `[]`) is no longer overridden by that match (SW-413).

## 0.82.0

### Minor Changes

- 4a6a8b3: SW-478: an approval given at the root `/check-in` now reaches a waiting workspace as a file it acts on, with no second prompt. The ICM spec, implement and review stages (feature `spec.md` and `review.md`, bugfix `fix.md` and `review.md`, refactor `review.md`) now start their output with `status: proposed`. Their human check flips it to `decided`, and the router enters the next stage when it reads `decided`, the way 01_research already did. The `check-in` tool's `gates` also lists a `pr-*.md` at `status: draft`. The `check-in` skill ships in the werkmeister plugin. Its gate-file row now covers PR approvals and stage "proceed"s, which before went back to the person to type again, and the reverted SW-309 pane-form row is gone. After upgrading, remove any hand-copied `check-in` skill from your workspaces root's `.claude/skills/`.
- 28828ce: SW-517: every ICM stage's human check now asks through the harness's question tool, named by the new `HarnessLayout.questionTool`: `AskUserQuestion` on Claude Code, `question` on OpenCode. It asks at most 4 questions per call, in batches when there are more, each standing on its own, and the recommended option first. On `codex` and `mcp`, which have no such tool, it asks one numbered block at the end of the reply. The answer goes into the stage's output as its status, noted `(approved in chat YYYY-MM-DD)`. Autonomous self-checks are unchanged. Reaches a workspace at its next `workspace init`.

### Patch Changes

- 9e650ec: SW-495: the approval notes (`(approved in chat YYYY-MM-DD)`, `(approved via check-in YYYY-MM-DD)` and their PR-file YAML-comment forms) now come from one export, `APPROVAL_NOTE` in `pr_rules.ts`, which builds the generated approval text. A new test fails when the `w9r-pr` skill, `docs/workspace-lifecycle.md` or the plugin's `check-in` skill spells a note any other way. The generated text is unchanged.

## 0.81.1

### Patch Changes

- 532983f: SW-526: the generated ICM contracts' test step gives the background log pattern without a trailing `echo "exit $?"` (read the exit code from the job's completion notice) and keeps the echo for a foreground call.
- 7689f33: SW-534: the implement-stage contract (feature and refactor) reruns the code review on the delta when the exercise changes code, and appends the result to review.md.
- c04d525: SW-535: the 04_propose contract tells the agent to file each follow-up that decisions.md promises, and write its issue key there, before writing the PR file.

## 0.81.0

### Minor Changes

- 4822338: SW-509: the fixture has a GitHub project for `o/<repo>#N` refs, so a seeded issue resolves to the fake gh. `with-fixture-workspace --issue o/app#1` (or `withFixtureWorkspace(fn, { issue })`, or `issue_id` / `group:` in a `--workspace` file) shows `issue start`, `pr open`, `pr status` and `workspace close` moves (`gh issue edit` / `close` / `comment`, for the lead and each member) in `--- gh calls`. Jira keys still resolve to Jira.

### Patch Changes

- 315ea0c: SW-483: `workspace init` writes `.devcontainer/devcontainer.json` only on a `harness: claude` workspace. On `mcp`, `codex` and `opencode` it writes none (the generated one installs and registers Claude Code only) and removes one it generated before; a hand-written file is kept.
- 3ef569b: SW-511: the fixture's fake docker logs a gate `exec` as `exec <container> <row command>`, not the whole argv with the inlined `with-temp-home` script, so `--- docker calls` shows which lint or test command ran.
- 8f25967: SW-520: every git call werkmeister makes drops `GIT_DIR`, `GIT_WORK_TREE` and `GIT_COMMON_DIR` inherited from a calling git (a `rebase --exec` step, a hook), so `git -C <dir>` acts on `<dir>` and not on the caller's repo. This covers `run`/`runAsync`, `runCapture` and every child started with `childEnv()` (handoff commit and push included), the `with-fixture-workspace` fixture, and the stale-build check. The test runners clear the same variables, so a suite started from `rebase --exec` can no longer re-init the real repo.

## 0.80.1

## 0.80.0

### Minor Changes

- 24ae868: SW-385: `harness: opencode` (checked on OpenCode 2.2.5). `workspace init --harness opencode` writes AGENTS.md, `.agents/skills`, a plugin in `.opencode/plugins/werkmeister.js` that runs the standards gate, PR guard and agent state, and `opencode.json` with the werkmeister MCP server (scoped by the workspace token) and shell deny rules for shared infra, other workspaces, global installs and `gh pr merge`. Session tools (`claude-send`, transcripts, the Workspaces pane) drive OpenCode over `opencode run` and `opencode session list` / `export`. Session-start context and auto-stop do not run on OpenCode.

## 0.79.4

### Patch Changes

- c9af0ba: SW-503: the grouped-PR stage contracts put each ticket's release entry in that ticket's own commit, so reverting one member keeps the others' notes.
- 53f0dc8: SW-505: the stage 03 contract says `output/review.md` must be a `| criterion | result | evidence |` table with PASS/FAIL result cells, so a prose review no longer costs a gate pass.
- 357d007: SW-506: the host test step in the ICM implement contract yields to a service's own `docker exec` recipe; the werkmeister repo's cli `validate:` text now says to build, test and run `with-fixture-workspace` through `docker exec` after `feature up`.

## 0.79.3

### Patch Changes

- fdc8418: SW-500, SW-501, SW-515: the ICM first-stage contract and `w9r-research` now say to run `werkmeister issue start` alone, as its own Bash call, so its allow rule matches. If that call is denied anyway, the agent records the denial, stops and tells the person. When the CLI reads stale, the agent tells the person to apply the printed fix and never runs it itself. `pr-rules` rule 3 runs `werkmeister pr open > .werkmeister/pr-open.log 2>&1` alone. The autonomous run limits allow `issue start`'s status move as well as `pr open`'s. In a grouped workspace every automatic issue move now covers the issue and each `group:` member: In Progress, In Review, Done and abandon. The grouped propose contract checks each member reads Done instead of closing it by hand.
- 973a6e5: SW-508: standards links ignore `GIT_DIR`, `GIT_WORK_TREE` and `GIT_COMMON_DIR` inherited from a calling git (a `rebase --exec` step, a hook), so they name the standards tree's own repo, not the caller's.
- 9e36c19: SW-510: a workspace's Claude settings no longer pre-approve `with-temp-home env WERKMEISTER_ROOT=* node --test:*` or its `--no-wait` twin, because `node --test <file>` runs any file, including one the agent just wrote. Both forms are now `ask` rules, and `machine migrate` moves them in existing workspaces. Tests run without a prompt through the registered test commands (`with-temp-home <test command>`), and the generated `werkmeister-context.md` now says so.
- 4e4fc2a: `werkmeister pr status` now marks a merged PR that sets `skip_release` as shipped (`release: none`) on the first run when its diff has no `.changeset/*.md` and the repo's `release_check` is changesets'. Before this, a test-only PR waited for a release tag until `release: none` was set by hand. A PR with a changeset still waits for its tag (SW-514). `with-fixture-workspace` gains `--pr-field <key>=<value>` to add front matter to the seeded PR file.

## 0.79.2

### Patch Changes

- b5aa231: SW-464: `with-fixture-workspace --workspace <file>` (and `withFixtureWorkspace(fn, { workspace })`) merges a YAML mapping into the fixture's workspace.yml, e.g. `group`, `work_type`, `context_strategy`. Under `context_strategy: icm`, the `--gate` preset writes its PR file, exercise.md and review.md where the icm strategy reads them, so a grouped icm fixture passes `pr gate` with no hand edits.
- 0ff080d: SW-466, SW-497, SW-467, SW-479, SW-465, SW-468: grouped ICM contracts tell the agent to regenerate a changed generated snapshot (e.g. `strategy-jit.snapshot.json`) inside each ticket's commit, and that commit order across tickets is free (the grouped 02_spec no longer fixes it). The grouped refactor 01_scope lists its steps under each ticket key. Every build stage's review brief rates a finding that can restart or write the host daemon, the real `~/.werkmeister` or another workspace as Must fix. `--group` keys are normalised by the tracker's `parseRef`, and the lead's own key is dropped (a lead-only list writes `group: []`). The `--work-type` help says it selects the ICM stages, and the `workspace init --group` help says "one PR, one commit per ticket".
- c40c1a9: `with-temp-home` waits at most 90 s for host load (was 10 min), so an agent's foreground call no longer times out before its command starts; `pr gate` keeps its 10 min budget (SW-469).
- 491f366: SW-470: the fixture parses a `--services` registry only under `--gate`, so a YAML error without it reaches `workspace init`'s own error.
- 97b0b89: SW-473: `with-fixture-workspace --exec-runs` (and `withFixtureWorkspace(fn, { execRuns: true })`) makes the fixture's fake docker run each `docker exec` command with `sh -c` in the fixture's code repo and return its exit code, so a fixture `pr gate` passes or fails on the registry's `lint` and a service's `test:`. Without it the fake still logs each exec and answers 0. `--exec-runs` must come first, and a workspace's Claude settings get `ask` rules for it (beside the wrapper's allow rule), because it runs the registry's rows on the host; `machine migrate` adds them to existing workspaces. The fixture also blanks `GITHUB_TOKEN`.
- 1cb2086: SW-475: `pr watch` claims a held wake by rename before appending to it, the way the hook claims it before delivering, so a hook that delivers while `pr watch` writes no longer hands the session the same wake twice.
- ff8cbb8: SW-476: a held `pr watch` wake (`.werkmeister/wake-nudge*`: the per-session file, a `.claimed` leftover, or the older `wake-nudge.json`) is git-ignored on the workspace record branch, so a record commit never takes it. `feature up` adds the rule to an older workspace and untracks one already committed.
- c21edc6: SW-482: the fixture's fake gh answers `gh pr view`, and `with-fixture-workspace --merged` (or `withFixtureWorkspace(fn, { merged: true })`) makes it report the PR merged, so a fixture run goes `workspace init → pr open → pr status → workspace close` with exit 0.
- 4a0a958: SW-488: Resume's open-session guard matches the workspace's harness, so in a `harness: codex` workspace an open interactive `codex` gets a pending "continue" instead of a headless `codex exec resume` beside it.
- d68fa02: SW-489: `pr watch`'s wake finds the folder a session started in through the workspace's harness, so a `harness: codex` session started in a code worktree records `session_cwd` at `pr open` and is resumed from there, not from the workspace root.
- e644b9c: PR rules and gate fixes (SW-494 group):

  - SW-494: a `pr watch` conflict wake tells the session to rebase onto `origin/<base>` (never merge it in), to take the base's copy of a conflicting generated file and regenerate it, and prints the person's `git -C <worktree> push --force-with-lease=<branch>:<old sha>` filled in; `pr-rules.md` rule 5 says the same.
  - SW-493: a chat reply of "continue" counts as approval, beside "decided", "approved" and "proceed".
  - SW-116: `pr-rules.md` says `pr open` runs the gate itself, so `pr gate` is only for checking without opening.
  - SW-155: the PR file's acceptance table takes `MANUAL` for a criterion only the reviewer can check; the gate passes it and lists it.
  - SW-119: a registry `test: none` (or `test: "none: <reason>"`) marks a service with no tests; the gate reports it skipped with the reason.
  - SW-490: `pr gate` fails while a decided question in `decisions.md` promises a follow-up and names no issue key.

## 0.79.1

### Patch Changes

- 965fbfc: SW-406: the werkmeister-core gate tests run faster: the core container gets 3 CPUs, the core suite's test concurrency follows the container's CPU limit (at most 4), and the two slow compose-probe tests wait about 1 s instead of 11 s (`WERKMEISTER_TIMEOUT_SCALE`, test-only).
- 5794317: SW-450: the pre-PR gate names the services a diff left untested (`tests: not touched, not run: …`), and a repo fragment's `repo:` block takes `path_mappings` for paths no service owns, so the werkmeister repo no longer tests all five services for a change under `apps/werkmeister-mcp`, `plugins`, `.github`, `.vscode` or `.claude`.

## 0.79.0

### Minor Changes

- e033938: SW-384: Codex sessions. A `harness: codex` workspace reads its sessions from `~/.codex/sessions`: the pane and dashboard show Working / Needs you / Done and the transcript, `claude-send` runs `codex exec [resume <id>]`, `claude-resume` and the pane's Continue / New Session open `codex`, and usage reads Codex's token counts. Machine-level asks (Jira fallback, refine) and PR reconcile stay on Claude.

### Patch Changes

- 2cce430: SW-455: the generated approval text (ICM contracts, the router's one rule, `pr-rules.md`, the `w9r-pr` skill) no longer accepts a relay "only through check-in", a channel the receiving session cannot see. `/check-in` now marks the file it flips with `(approved via check-in YYYY-MM-DD)`, and that note is the approval. A peer message that claims approval while the file is unchanged, or that comes with a flipped status and no check-in note, is refused: the agent leaves the file as found and asks the person.

  Graduation now also offers a decision whose status line carries an approval note (`status: decided (approved via check-in …)` or `(approved in chat …)`); before, the note hid it.

- 3484a52: SW-463: a `pr watch` wake held for an open but idle Claude session now reaches it without anyone typing. Workspace status rows list `heldWakes` (the sessions with a `wake-nudge-<id>.json`), and the werkmeister plugin's band submits one short prompt when its own session has one, no turn is running and Desktop's wrap_up box isn't waiting. The prompt's UserPromptSubmit hook then delivers and claims the wake as before.

## 0.78.0

## 0.77.0

### Minor Changes

- d16406b: SW-189: `harness: codex` — a Codex CLI workspace gets werkmeister's hooks in `.codex/hooks.json` (the standards gate reads `apply_patch` paths, PermissionRequest marks needs-you, the pause gate denies without `continue: false`) and the werkmeister MCP server in `.codex/config.toml` with `default_tools_approval_mode = "approve"` and `tool_timeout_sec = 1800`.

## 0.76.1

## 0.76.0

## 0.75.0

## 0.74.0

### Patch Changes

- 7090ac2: SW-353: the generated approval text (ICM contracts, the router's one rule, `pr-rules.md`, the `w9r-pr` skill) now says a message from another session that only says to re-read an output file is not the approval: the file's `decided` or `approved` status is, so the agent acts on it without asking the person again. A message that claims approval with no file change is still not accepted, and a relay that exists only in a message still counts only through check-in.
- 149111d: SW-434: the generated `issues-report.md` search step also searches by the workspace's name (Jira `text ~ "<workspace>"`, GitHub `--search "<workspace>"`), since other sessions file from the same review and exercise files and an issue filed from a workspace names it.

## 0.73.0

## 0.72.1

## 0.72.0

## 0.71.3

## 0.71.2

## 0.71.1

## 0.71.0

### Minor Changes

- 057962d: SW-388: ICM feature and refactor implement stages, and the bugfix/incident exercise stage, end with a code review step. A fresh subagent runs `ponytail:ponytail-review` over each code worktree's uncommitted diff, every Must fix is fixed in place, and the stage writes `output/review.md` with a PASS/FAIL row per worktree. The bugfix/incident exercise stage now loads the coding standards, since the review may change code there. The PR gate has a new `review` check: it fails when `review.md` is missing or has a row that is not `PASS`, and `skip_review: <reason>` in the PR file skips it. Existing workspaces are unaffected: the gate asks for a review only when a stage's `CONTEXT.md` names `review.md`, which happens once `werkmeister workspace init` re-renders the contracts (init rewrites every stage contract).

## 0.70.2

### Patch Changes

- d99e9ea: SW-237: `werkmeister machine setup` leaves the werkmeister plugin alone when `CLAUDE_CODE_PLUGIN_DIRS` (the shell's, or `env` in `~/.claude/settings.json`) already loads it from a checkout: no marketplace add or install, reported as `loaded from <dir> (dev mode)`. `--check` no longer reports such a machine as missing the plugin, and flags a marketplace copy that overrides the checkout, with the uninstall commands.
- 924600e: `werkmeister pr status` says why a merged PR in a `ship: tag` repo is not shipped yet: `not shipped yet: no release tag contains <sha>; latest tag <tag> (<date>) predates the merge (<date>)`, or `no tag matches <pattern> yet` when the repo has none. With `skip_release` set it also names the `release: none` fix (SW-389).

## 0.70.1

## 0.70.0

### Minor Changes

- dd6aed2: Revert SW-309: agents no longer ask through Markdown forms, and /workspaces cards no longer show the `❓ <file> · N open` line or the Answer sheet. ICM stages go back to their earlier gate files, `decisions.md` goes back to its earlier format, and werkmeister-core drops `parseForm`, `applyAnswers`, `formErrors`, `submitForm` and `openForms`. A replacement is tracked in Jira.

### Patch Changes

- c4263c6: The `werkmeister-install` one-shot runs `pnpm install --frozen-lockfile` on every run instead of skipping while the lockfile stamps match: pnpm's own up-to-date check takes seconds and restores a package missing under the `node_modules` volume, which the stamps cannot see; the npm path keeps the stamp skip (SW-362). The PR gate runs that one-shot once for a container it keeps: `compose up` of a running service leaves it as is and re-runs the exited setup, so a kept container's rows run on a checked volume. Its `containers` row reads `kept (… already running, setup one-shot re-run)`.

## 0.69.0

### Minor Changes

- 2a72809: The Claude adapter's `ask` helpers (starting-prompt refine, issue distillation, the Jira Atlassian-MCP fallback) run through the Agent SDK with structured output instead of scraping `claude -p`'s stdout: a failed run names the SDK's result subtype. `@anthropic-ai/claude-agent-sdk` is a required dependency of `werkmeister` again (SW-386).

## 0.68.0

### Minor Changes

- 9368784: `werkmeister registry sync --from <worktree> --out <file>` merges that checkout's `.werkmeister/services.yaml` in place of its repo's fragment and writes the registry to `<file>`, so a fragment change can be proven inside the workspace before merge. `~/.werkmeister` is left untouched; `--check` works against `--out` too (SW-281).

### Patch Changes

- b442dfd: Devcontainer workspaces install the ponytail plugin in `postCreateCommand`, into the shared `~/.claude` volume, so Claude sessions inside the container run with ponytail like host sessions do.
- 2c525f2: SW-377: the werkmeister-install-check hooks ship with the Claude Code plugin. The plugin's hooks module runs `skills/install-check/check.sh --fix` when an interactive session starts and, after a repair, refuses the person's next typed prompt once; messages from other sessions, background notifications, slash commands and headless sessions are never refused (SW-348). `werkmeister machine setup` retires the hand-copied `~/.claude/settings.json` hook entries and names the leftover `~/.claude/skills/werkmeister-install-check` folder.

## 0.67.0

### Minor Changes

- b0496a9: SW-188: a generic MCP adapter. `werkmeister workspace new --harness mcp` (config `harness`, env `WERKMEISTER_HARNESS`) generates a workspace for any agent harness with MCP and skills: `AGENTS.md` instead of `CLAUDE.md`, skills in `.agents/skills`, no subagents, and hooks reported as unavailable (`hooks: unavailable on mcp …` at init and `up`, the `hooks` MCP tool's new `hooks` field, a note in `AGENTS.md`) rather than silently missing. The harness connects to the host daemon at `http://127.0.0.1:3002/mcp`; `docs/harnesses.md` says how for Codex CLI, Cursor and Copilot CLI.

## 0.66.3

### Patch Changes

- 8efb3ce: A message relayed from another Claude Code session now shows in `claude-transcript` as a user turn, and the new `relay-check` MCP tool says whether a relay sent at a given time was picked up by the workspace's session. When it was not, it returns `not picked up: type <text> in <session>` for the check-in skill to report instead of a success (SW-348).

## 0.66.2

### Patch Changes

- adf5e2a: The generated `.werkmeister/werkmeister-context.md` now marks each host whose service has a `feature_router` with no remote upstream as answering only while a feature runs that service (in Quick Health Checks and Proxy Routing), and tells the reader to check `~/.werkmeister/infra/proxy/features.json` before reading a TLS reset (curl exit 35) with a healthy `w9r-caddy` as an outage.
- 99e3380: `werkmeister pr gate` now prints `✓ containers: skipped (<container> already running)` when a running feature container means it skips starting a service, instead of omitting the row.

## 0.66.1

### Patch Changes

- c5b8878: `werkmeister feature up` and `workspace init` now render a workspace's `compose.yml` with each of its repos' own `.werkmeister/services.yaml` fragment merged over the global registry, the way the pre-PR gate already tests a branch. A branch that changes a service's `command:`, image, setup or volumes runs that change in its feature containers before merge; other repos' services still come from the registry, which is left untouched (SW-337).

## 0.66.0

### Minor Changes

- 2da3414: SW-341: `werkmeister feature up` (including `--service`) and `werkmeister infra proxy-reload` now resolve every routed hostname after regenerating the Caddyfile and warn about any that does not resolve to 127.0.0.1 on this machine, printing the exact `echo "127.0.0.1 <hosts>" | sudo tee -a /etc/hosts` line and pointing at `werkmeister machine setup`. The command still succeeds.

### Patch Changes

- d543024: Machine config writes (`werkmeister machine config --write`, `machine setup`, `machine migrate`) refuse inside a workspace container with `INSIDE_CONTAINER`: the container's HOME is the host home and `~/.werkmeister` is bind-mounted, so a write there pinned the host's `werkmeister_root` and `env.sh` to the container's `/app/apps/cli` (SW-354). A config relocated with `WERKMEISTER_CONFIG_FILE` is still written. The `setup_run_pending` test, which did the writing from the PR gate's container, now stubs the writers.
- a2a7db3: `werkmeister feature up` commits the `.claude/settings.json` and `.werkmeister/claude-permissions.json` it rewrites on the record branch (`chore: refresh Claude settings`), the way `workspace create` commits them, instead of leaving them uncommitted when a werkmeister upgrade added a permission rule since the workspace was inited.

## 0.65.0

### Minor Changes

- 7fa111c: `werkmeister pr status` (and the PR watch pass) now notices a merged PR that changes its repo's `.werkmeister/services.yaml` fragment. By default it prints `registry sync needed: <repo> fragment changed in <url>` and shows it on the workspace card. With `sync_on_merge: auto` in the fragment's `repo:` (or in `services.local.yaml` under `repos.<repo>`), it fast-forwards the clean source checkout, runs `registry sync`, prints what changed and names the running features to bring up again with `werkmeister feature up`.

## 0.64.2

### Patch Changes

- 3c8f294: SW-336: `werkmeister pr gate` (and `--tests`) runs each touched service's test in that service's own container, starting it on demand with its setup service, whatever its `type`. Before, a touched `web` service's test ran in whichever sibling container was running or started (e.g. an `api` service's), with the wrong image and `node_modules`. Lint and the release check still use any one container of the repo.

## 0.64.1

### Patch Changes

- d1f17bc: A workspace whose worktree is the werkmeister repo now pre-approves the built CLI run through its temp-HOME wrapper (`Bash(<workspace>/.werkmeister/bin/with-temp-home <worktree>/apps/cli/werkmeister:*)`), so the auto-mode classifier no longer refuses a CLI-level exercise. The bare wrapper is still never allowed. Existing workspaces pick the rule up with `werkmeister machine migrate`.
- ce1256e: SW-231: the generated `werkmeister-context.md` tells the exercise step to start each command with the `with-temp-home` script (`with-temp-home env WERKMEISTER_ROOT=… <cmd>`) and names the allow rule `Bash(<script>:*)` that covers it, so a permission rule can match.
- 3223e06: SW-343: `machine setup` without a TTY (or with `--yes`) now reports the skipped CA trust and /etc/hosts as ⚠ with the command to finish, and ends with "Setup incomplete" instead of "Machine is set up."

## 0.64.0

### Minor Changes

- a34b387: A repo can carry its own standards in `<repo>/.werkmeister/standards/`, laid out like the global standards tree. A workspace that checks out the repo loads them on top of `overrides.standards_dir`, and they are active there without an archetype naming them (`standards_override.remove` still drops one). Their generated `w9r-*-standard` skills link to the repo they came from. `werkmeister standards check` also validates every repo tree under `paths.repos_root` and fails when a repo module reuses a global module's `domain`; the global one wins at load time. `checkStandards()` returns the repo trees it checked as `repoTrees`, and `loadStandardsModules` takes the workspace's repo paths as a second argument.

### Patch Changes

- 90c30e8: SW-335: `werkmeister machine detect` names the shared install's `node_modules_volume` `<repo>-node-modules` instead of `node-modules`, so two repos in one workspace no longer share one install volume (an existing fragment's name is kept on a re-run). With a lockfile, the install command is npm's clean install or `pnpm install --frozen-lockfile`, so an up can't rewrite it. New docs page: docs/repo-setup.md, on setting up a repo for Werkmeister.

## 0.63.0

### Minor Changes

- 7b92579: `werkmeister pr gate --tests` runs the gate's lint and test rows in the workspace container on the uncommitted tree; the implement stage runs it so container-only failures show before `pr open` (SW-316).

## 0.62.1

### Patch Changes

- 63f4d97: SW-324: `werkmeister issue view` prints the whole description instead of cutting it at 4000 characters without a sign. Where the cap still applies (the briefing that refine and the form pre-fill feed to a model), the text now ends with `[cut: N more characters not shown]`. `issueBriefing` takes an optional `{ full: true }`.

## 0.62.0

### Minor Changes

- 506e04b: SW-309: agents ask a person through Markdown forms. Each question in a form is a `## ` heading with `status: proposed`. Options are `- ( )` (pick one) or `- [ ]` (pick any), with `(recommended)`, `Other:`, and an empty `**Label:**` text box. `decisions.md` uses this syntax, every later ICM stage except propose ends by writing `output/question-approval.md`, and a question that comes up partway through a stage goes in `output/question-<slug>.md`, after which the agent stops. On the /workspaces pane, a workspace card with an open form shows `❓ <file> · N open`. Its Answer button opens the form inside the card as one sheet with one Submit. Submit writes the ticks and text back, changing only those lines and the `status:` line, refuses when the file changed after it was drawn, and asks the root session to relay "gate decided, continue". New in werkmeister-core: `parseForm`, `applyAnswers`, `formErrors`, `submitForm` and `openForms`. A `question-*.md` file never counts as a stage's output.

## 0.61.0

### Patch Changes

- c0b4184: SW-304: the generated human checks, the ICM one rule, `pr-rules.md` and the `w9r-pr` skill now say a direct chat reply from the person ("decided", "approved", "proceed") counts as the approval: the agent flips the status itself and notes it, e.g. `(approved in chat YYYY-MM-DD)`. An approval relayed by another session counts only when it arrives through check-in.
- 1843168: SW-313: a `pr watch` wake can now fix the PR in a workspace without `autonomous`. The headless turn gets the workspace's autonomous allow and deny rules, and the pass waits for it. Refused calls that left the fix behind (uncommitted edits or unpushed commits) show as `auto-fix blocked: needs approval — …` in the log and as `needs-you` on the workspace card; refusals the agent got around are one `refused and retried` log line. A wake for a session that is still open, idle included, is held (with `needs-you`, `waiting for your open session: …`) instead of forking that session's history.

## 0.60.2

### Patch Changes

- a9d211b: SW-187: Claude Code-specific code now sits behind a harness interface (`harness()` returning a `HarnessAdapter`), with the Claude adapter under `harness/claude/` in core, the MCP server, the CLI and the VS Code extension. That covers the `claude` CLI calls, `CLAUDE.md` and hooks generation, the transcript reader, usage and pricing, session driving, the 4 `claude-*` MCP tools, `detect --assist`'s Agent SDK resolver, the `claude --continue` terminals, `wrap_up` and PR rule 5's Desktop sentence. No behaviour change: generated workspace files and the MCP tool list are identical, and every old export from `werkmeister-core` still resolves.

## 0.60.1

### Patch Changes

- 9238da2: SW-270: `werkmeister workspace close --no-pr "<reason>"` (MCP `close-out` `no_pr`) closes a workspace whose work changed no repo as done, not abandoned. It needs no PR files, `postmortem.md`, and every code worktree clean with no commits ahead of its base, and refuses with the failing repo named otherwise. The issue moves to Done with `No PR needed: <reason>`, which goes in `closeout.md` too. A no-PR workspace closed without the flag now hears about `--no-pr` beside `workspace abandon`.
- 35c2dd8: SW-286: `pr gate` / `pr open` check `exercise.md` with the PR-file checks, so a malformed exercise table (`PASS: …`, `(reproduces bug)`) fails before any test command runs instead of after them. The generated ICM contracts that write `exercise.md` (03_implement, the bug-fix/incident 03_exercise, the refactor implement stage) now say the result cell is exactly `PASS` or `FAIL` with output in its own column (`| check | result | evidence |`, or `detail` for 03_exercise), that this holds for every table in the file, and that a superseded run goes in prose, not a `FAIL` row. 04_propose says the same for every result-column table in the PR body, and the JIT `w9r-test` skill matches.
- 316d1d6: `werkmeister issue start` prints a `CLI:` line saying whether the installed werkmeister is current (the latest release, or a link on `main` containing `origin/main`) and the fix when it is stale; 01_research step 0 tells the agent to stop on a stale CLI.

## 0.60.0

### Minor Changes

- 429226a: SW-271: `werkmeister issue start`, step 0 of the first ICM stage and of JIT's `w9r-research`, now also brings each code worktree up to its base. It fetches origin, and a branch with no commits of its own is fast-forwarded to `origin/<base>`. A branch with its own commits, uncommitted changes, or a fetch that fails is left as is, with a `Worktree:` line such as `app: 4 commits behind origin/main (has its own commits, left as is)`. It still exits 0, so a stage never fails on it. A wave workspace created days before its run no longer starts research on stale code.

### Patch Changes

- c73f9ee: SW-262: the PR gate's host-load wait is one 10 min budget for the whole run, shared by lint, each test and the release check, instead of up to 30 min before each one. Before it waits, `pr gate` / `pr open` says how long it may wait (`waiting up to 10 min for host load …`) and prints a `still waiting …` line each minute; once the budget is spent the remaining checks run at once and their rows say so. `werkmeister internal wait-load` (run by `with-temp-home`) waits up to 10 min the same way. `_shared/pr-rules.md` rule 3 and the 04_propose contract now say to run `pr open` detached with `nohup … ; echo "exit $?" >> .werkmeister/pr-open.log` and read the log to the `exit` line (SW-266, SW-273, SW-298).

## 0.59.4

### Patch Changes

- ab40ce4: SW-280: the issue extractor and brief format now pick and name a service whose container the ticket measures, so `werkmeister feature up` starts it.

## 0.59.3

### Patch Changes

- a68920b: SW-299: the workspace lookup from a container's compose label gives its `docker ps` the teardown's 300 s limit, so a lookup starved on a loaded host no longer reads as "no workspace" (`pause` failed `NO_WORKSPACE`). Test-only: the forward-probe tests give healthy probes 30 s, and pause-resume's fake Engine keeps idle connections open across a blocked event loop.

## 0.59.2

### Patch Changes

- c87d8b7: SW-279: a run whose `WERKMEISTER_CONFIG_FILE` is not the default `~/.werkmeister/config.yaml` (a temp-HOME fixture) no longer reloads or starts the shared `w9r-caddy`. Before, `workspace abandon` / `workspace close` on such a fixture loaded the fixture's Caddyfile into the real proxy and took routing down for every workspace. `reloadCaddy` and `startCaddy` now skip with `Caddy reload skipped (WERKMEISTER_CONFIG_FILE is not the default home)`, as they already did under `WERKMEISTER_FIXTURE=1`, so teardown, `feature up` / `down`, `infra proxy-reload` and the MCP tools all leave the shared proxy alone.

## 0.59.1

### Patch Changes

- db3505a: SW-264: the generated `with-temp-home` exports `WERKMEISTER_HOST=http://127.0.0.1:1` unless the caller already set it, so a run under a temp HOME can no longer reach the real daemon on :3002; daemon calls raise `DaemonUnavailable` and take their local fallback. Existing workspaces pick it up with `werkmeister machine migrate`.

## 0.59.0

### Minor Changes

- 6e4707d: SW-268: `werkmeister machine config` (bare or `--show`) now also prints the whole `config.yaml` as YAML with secrets masked: any value under a key named like `token`, `secret`, `password`, `credential`, `api_key`, `private_key`, `access_key` or `auth` (so `jira.api_token`) prints as `<redacted>`, and empty values stay empty. The autonomous run limit that says not to read the real `~/.werkmeister` now points agents at this view.

### Patch Changes

- 0b6e9c3: SW-277: test-only. The wrapper npx-bootstrap test runs the wrapper async with a 120 s limit (macOS's first-exec check of its fresh stubs slows with host load), and `infra-retire-legacy`'s `argvOf` names a missing docker-stub line and prints the whole log instead of throwing a TypeError.
- d7ba2ba: SW-278: `werkmeister pr gate` no longer passes silently with zero tests run when a PR's changed files map to no service (for example, the registry has no `repos:` entry for the worktree). It fails a `tests` row that names the files, unless the PR file sets `skip_tests: { tests: <reason> }`. An empty diff and a docs-only diff (all `no_service_paths`) behave as before. The `cli` validate text now says what a gate fixture needs.

## 0.58.0

### Minor Changes

- 80b6117: SW-249: the generated `.devcontainer/devcontainer.json` passes `CLAUDE_CODE_OAUTH_TOKEN` from the host at every attach (`remoteEnv`, `${localEnv:CLAUDE_CODE_OAUTH_TOKEN}`), so a container started with a `claude setup-token` token set needs no Claude login, and no generated file holds the token. Every workspace's container now mounts one shared `~/.claude` volume, `werkmeister-claude-home`, so you log in once; each container still reaches only its own workspace, because the werkmeister registration lives outside the volume and sends that workspace's token. Close-out never removes the shared volume. The per-workspace `features-claude-home-<workspace>` volumes from 0.54.0 are no longer used; drop them with `docker volume rm`.

## 0.57.0

### Patch Changes

- 1cbdd5d: SW-208: `pr open`, `pr status` and `pr gate` resolve `gh` through `WERKMEISTER_GH_BIN` and `docker` through the new `WERKMEISTER_DOCKER_BIN`, as do `runCapture` and `proc.run`/`runAsync`. A fixture run of the built CLI can therefore fake every gh and docker call. A fake first on PATH is not enough, because `childEnv()` puts `/opt/homebrew/bin` and `/usr/local/bin` ahead of it.
- 11d002e: SW-257: taking down the pre-rename `sandbox-infra` stack no longer gives up when the `docker ps` / `docker volume ls` check for held containers takes over 10 s on a loaded host; the check now waits as long as the teardown does, so `infra start` and `down` still free the old stack's ports and volumes.

## 0.56.0

### Minor Changes

- d8c9205: SW-160: `werkmeister pr watch` is werkmeister's own auto-fix. While a PR is open, each pass wakes the session that opened it, in one message, when a check on the head commit fails (with the first error lines of `gh run view --job <id> --log-failed`), when a review or comment arrives (quoted), or when the PR conflicts with its base (with the base commits that moved). Each event is claimed once in the PR file (`notified_checks`, `notified_review`, `notified_conflict`). A terminal or VS Code session whose transcript changed in the last 5 minutes is held and woken on a later pass, so a headless turn never runs beside a live one. PR rule 5 no longer turns on the desktop app's Auto-fix (`ccd_pr set_monitor`), and `pr open` no longer prints the `<pr-created>` marker.

## 0.55.1

### Patch Changes

- a1a40a1: SW-260: give `refreshKubeconfig`'s local `kubectl` calls 30 s and 15 s instead of 10 s and 5 s, so a loaded host no longer reports a missing kubeconfig.
- 378260d: SW-254: a daemon older than the CLI no longer fails with only `Tool scheduler not found`. When the daemon answers that it has no tool the CLI called, the error says the daemon is older than the CLI and names `werkmeister daemon restart` (code `DAEMON_STALE`). Other daemon errors are unchanged.
- 6cf6e82: SW-259: under `node --test`, the Docker client gets a dead socket unless the test file called `useDockerEngine()` (fixtures.mjs), so a core test can no longer read the host engine's containers by accident, even when `DOCKER_HOST` is set. Outside a test run nothing changes.

## 0.55.0

### Minor Changes

- b64c8ea: SW-186 (breaking): the CLI is grouped by noun — `feature`, `workspace` (`ws`), `pr`, `issue`, `infra`, `machine`, `budget`, `daemon` and `internal` — e.g. `up f` is now `feature up f`, `init-workspace` is `workspace init`, `close-out --abandon` is `workspace abandon <reason>`, and the hook commands are `internal gate|pr-guard|agent-state|session-end`. Every old spelling still runs, with the same arguments, and prints one deprecation line on stderr; they are removed in 0.58.0. `werkmeister --help` lists the groups.

  After upgrading, run `werkmeister machine migrate` (`--check` first to see what it would change): it rewrites each workspace's hooks, permission rules and `with-temp-home`, replaces the stale `SANDBOX_MCP_TOKEN` in `secrets.env`, and points Claude Desktop at `werkmeister internal mcp`. Upgrade the CLI and the Claude Code plugin together, and restart open Claude sessions.

  Also: `feature up <f> --service <name>` starts one service (SW-132); `machine config --check` names `--write` only for problems it fixes (SW-162); new `budget status` and `daemon status|install|uninstall|restart`; gen-docs writes one man page per `noun verb`.

### Patch Changes

- 5816545: SW-236: `werkmeister machine setup` no longer leaves the host daemon (or the pr-watch agent) down when `launchctl bootstrap` races the bootout and fails with 5: it retries up to 5 times, 1 s apart. A re-run now bootstraps an agent whose plist is unchanged but isn't loaded, so "re-run to retry" works.
- 662dcfd: SW-239: under `node --test`, `sandboxRoot()` (and so `monorepoRoot()`) throws unless the test called `pinWerkmeisterRoot()`, so a new core test can no longer depend on the unpinned root. Outside a test run nothing changes.
- 1200605: SW-245: `up` now removes a feature with no local services from the waiting queue when it starts it, so the scheduler no longer leaves it waiting and re-ups it on every grant.
- 3e0b4a0: SW-246: the scheduler writes a feature's `waiting.json` before `queue.json` when it queues it (`admit` waiting, or preempted), so a workspace with no `.werkmeister/` gets the ENOENT error and stays out of the queue instead of showing as waiting in `status` with a session that never learns it is queued.
- 2237edb: SW-247: the PR gate's exercise and acceptance checks fail on a result cell that is not exactly `PASS`, such as `FAIL — reason` or `skipped`, in any table with a `result` column. Before, only a cell reading exactly `FAIL` was caught.

## 0.54.0

### Minor Changes

- eaa500b: SW-138: `init-workspace` writes `.devcontainer/devcontainer.json`, so a Claude Code agent in a dev container drives the host daemon on 3002 with the workspace's token; see users-guide § Running the agent itself in isolation.

## 0.53.0

### Minor Changes

- c22be3d: The host daemon now owns the scheduler (SW-185): slot leases, the waiting queue, and starting waiters.

  - **Through the daemon:** the CLI, the stdio MCP server and the dashboard ask the daemon (`POST /api/tool`, machine token) to allocate, read and release slot leases, admit or queue a feature (including preemption), and read the waiting queue. VS Code reaches it through the CLI and the `status` tool. Agents can't call these ops: they aren't on `/mcp`.
  - **Starting waiters:** after a client's `stop` or `down`, the daemon starts the next waiting feature in the background. The CLI prints `The daemon will start the next waiting feature (N waiting)` and no longer starts the waiter's containers itself. The `pr watch` tick still starts waiters.
  - **Fallback:** with no daemon (or no daemon token, as in CI and tests), a client warns once and schedules in its own process against the same `~/.werkmeister/scheduler/` files and locks. The daemon reads those same files, so existing leases and waiters carry over on upgrade with nothing to migrate.
  - **Fix:** `/api/tool` waits up to 15 minutes for a tool instead of the MCP SDK's 60 s, so a long close-out or grant isn't cut off.

## 0.52.1

### Patch Changes

- 29a1404: SW-224: the generated `with-temp-home` waits before its command while the host's 1-minute load is above `budget.host_load`, using the pr gate's wait (same default, same 30-minute cap, then it runs anyway and says so), through the new internal `werkmeister wait-load`. `WERKMEISTER_NO_WAIT=1` skips it; with no `werkmeister` on PATH the wrapper runs at once.
- a69799c: SW-235: an autonomous workspace's BRIEF.md no longer tells the agent to ask the user about its open questions. `## Open questions` drops the "Ask / Confirm with the user …" sentences that follow each question, and says to decide each one per the run limits and record the choice under `## Recommendations for reviewer`. Interactive briefs are unchanged.

## 0.52.0

### Minor Changes

- e75909c: SW-206: `werkmeister close-out` (shipped and `--abandon`) writes `usage.md` and `usage.json` into the workspace record before the folder is removed, committed and pushed with `closeout.md`. They hold token totals by model, the USD estimate, per-session rows (first and last turn, turns, models), wall-clock time, approximate per-stage timing, and the run's werkmeister version and commit, model, autonomous setting and ticket. `closeout.md` gets a one-line `Usage:` summary. A retry after a failed removal keeps the first snapshot; a workspace with no transcripts still gets one that says so. The `workspace-usage` MCP tool's sessions gain `firstTurn`, `lastTurn`, `turns` and `models`.

### Patch Changes

- d1fc18a: SW-198: `pr open` prints the full gate output (`<repo>: gate passed` and every ✓/✗ row, the same text as `pr gate`) before it pushes, not only when the gate fails.
- a8203cc: SW-219: for a repo whose registry entry has a gate `lint` command, the generated `werkmeister-context.md` How to validate test commands end with `&& <lint>`, so the implement stage that runs them catches a format error before `werkmeister pr open`. Repos without `lint` render unchanged; the PR gate's own lint row is unchanged.

## 0.51.1

### Patch Changes

- 5e12dac: SW-209: `pr gate` and `pr open` wait before each lint, test and release check while the host's 1-minute load is above `budget.host_load` (default twice the CPU count, `0` off), for up to 30 minutes, then run anyway and say so; `--no-wait` skips the wait. A failed check ends with the host load, and the generated `with-temp-home` prints the host load when its command fails, so a timeout under load reads as load.

## 0.51.0

### Patch Changes

- a6b8980: SW-205: workspace records no longer push to a stale repo. `werkmeister setup --check` now fails when `repos_root/sandbox-workspace`'s origin isn't `overrides.workspace_repo` (or the `<gh user>/sandbox-workspace` default), naming both URLs; SSH and HTTPS forms of the same owner/repo match. `werkmeister setup` asks before repointing origin to the configured HTTPS URL, keeps the old URL as a remote named after its owner, then fetches; non-interactive runs change nothing and print the commands. It never fetches a mismatched origin. `werkmeister workspace` refuses to create a record worktree until they match.

## 0.50.2

### Patch Changes

- f9a45e5: SW-183: lock waits no longer block the event loop. `sandboxLock` now awaits a timer between retries instead of `Atomics.wait` and always returns a promise, so two concurrent `up` calls through the HTTP MCP server both finish instead of hanging the server (the Caddyfile lock had no timeout) or failing after 30 s (the slot lock).

## 0.50.1

### Patch Changes

- 18d4490: SW-193: a merged PR that needs no release now reaches `shipped`. When the gate's release check runs and reports nothing to bump (changesets' `NO packages to be bumped`), `werkmeister pr open` writes `release: none` into the PR file, and `werkmeister pr status` ships that PR on merge instead of waiting for a release tag that will never contain it, so close-out is no longer stuck. A PR that needs a release still waits for its tag, and `skip_release` still only skips the gate's check.
- 16e90f7: SW-194: `werkmeister pr gate` and `pr open` fail fast when a PR file's `repo:` is not the code worktree's `git remote get-url origin` (SSH and HTTPS forms, with or without `.git`). The `repo` row names the field and shows both values, where the mismatch used to surface as a `gh pr create` GraphQL error. The Stage 04 contract and PR rules now say to take `repo:` from that command.
- 5d2bdcf: SW-199: `pr open` with PR files that exist but are not approved now lists each file and its status (`pr-app.md is at status: draft; set status: approved to open it.`) instead of telling the person to write a file that is already there. "No matching PR file … Write …" is kept for a workspace with no PR files.

## 0.50.0

### Minor Changes

- 050e6a6: SW-181: a file-backed scheduler. A slot is leased in `~/.werkmeister/scheduler/leases.json` the moment it is allocated, so back-to-back creates get distinct slots, and `up`, the gate and `pr open` never move a leased slot: they fail naming whoever sits on it. `up` admits a feature only when the budget (Docker's memory minus 1G and its CPUs by default, `budget:` in config.yaml to override) has room for its memory reservations and CPU limits; otherwise it waits in a queue, its session is held like a pause, and it starts when another feature stops or on the `pr watch` tick. A person's `up` may stop an autonomous feature to make room (`budget.preempt: false` turns it off). The gate checks its ports are free before starting anything, `status` shows the queue, and generated compose sets `memswap_limit` equal to each memory limit.

## 0.49.0

## 0.48.0

### Minor Changes

- 2209de7: SW-182: idle-stop and the Resume nudge read a session liveness record the agent-state hook writes to `.werkmeister/agent-state.json` (`sessions`, keyed by session id), not Claude Code's session files. The hook now also runs on SessionStart; a workspace picks that up at its next `up`.

## 0.47.4

## 0.47.3

### Patch Changes

- 169783d: `werkmeister connect` replaces a host web server that holds its port but can no longer serve (SW-137). An example is an MCP server left running from a deleted worktree that answers 400 to every request. `start()` and `status()` now check the server over HTTP with a JSON POST, instead of trusting a live PID or an open port. The `web-servers-self` test runs on an ephemeral port and kills anything it spawned, so it can no longer start a detached server on the real port 3002.

## 0.47.2

### Patch Changes

- 6de7585: `werkmeister pr gate` and `pr open` run the PR-file checks (stages, acceptance, approved) first and stop before any test command when one fails (SW-150), so a malformed PR file fails in seconds instead of after every registry test command. The acceptance failure message and `pr-rules.md` now state the accepted format: a result cell that is exactly `PASS` or `FAIL`, evidence in its own column.

## 0.47.1

### Patch Changes

- 74e0654: The generated ICM `01_reproduce` and `01_research` contracts ask each decision that renames, keeps or removes a name, fallback or alias for its definition site and the `git log -S` commit that introduced it, and list "remove" as an option when that commit marks a transition or legacy alias (SW-123).

## 0.47.0

### Minor Changes

- 5556fd4: Workspaces ship a temp-HOME test wrapper (SW-124). `init-workspace` writes `.werkmeister/bin/with-temp-home <cmd…>`, which runs a command with a fresh `mktemp -d` HOME and removes it on exit (keeping corepack's cache, so pnpm isn't re-downloaded). `werkmeister-context.md` states each host test command through it, the allow rules pre-approve the wrapped form, and the ICM test step tells agents, and the subagents they brief, to run every test command through it.

### Patch Changes

- ddf7977: The reload step of generated stage contracts no longer forbids `werkmeister up` outright (SW-135): if the container is not running, the agent runs `werkmeister up` once first, because a never-started container has no `pnpm` and `docker restart` on it loops on "pnpm: not found". `docker restart` is only for reloading a running container. Applies to the feature `03_implement`, bugfix `03_exercise` and refactor `02_implement` contracts of new workspaces.
- 9b2283a: SW-148: `runCapture("gh", …)` resolves the binary through `WERKMEISTER_GH_BIN`, so `withFakeGh` fakes every core `gh` call and a test can no longer reach the real `gh` past `childEnv()`'s PATH. The fake now covers `api user` and `search prs` and fails closed on any other subcommand.

## 0.46.0

### Patch Changes

- 9273365: SW-136: `werkmeister config` with no arguments is now read-only — it prints the resolved config (what `--show` printed) and changes nothing. Writing `config.yaml`, `env.sh`, `~/.zshenv` and the Desktop MCP config takes `--write` (the wizard on a TTY, as the bare form ran before) or a value to set (`--repos-root`, `--workspaces-root`). `--show` still works; the `--check` hints now say `werkmeister config --write`.
- 59b5340: `werkmeister up` leaves a workspace's record branch clean (SW-144). The managed `.gitignore` now ignores compose.yml, compose.gate.yml and the runtime state files (`agent-state.json`, `last-exec`, `starts.json`). `up` adds those rules to an older workspace and untracks a committed compose.yml once. init-workspace seeds `.env` before writing settings, so its allow rules already match what `up` writes.
- d688847: ▶ Start work no longer dead-ends in auto mode (SW-157): when the pane's own `start_session` call is refused, it drafts a message in the hosting session's prompt box asking its model to make the same call with the same arguments, and the person presses Enter to send it. Run titles from `startArgs()` / `werkmeister start-args` are cut at a word with a trailing `…` instead of mid-word.

## 0.45.0

### Minor Changes

- 493cff4: ▶ Start work on the workspaces pane card starts a fresh workspace's run in a Desktop session (SW-153). `werkmeister start-args` and werkmeister-core's `startArgs()` build its title, model, prompt and run limits, the next-wave skill uses them, and an autonomous workspace's BRIEF.md now carries the run limits.

## 0.44.4

### Patch Changes

- 8ba5b70: SW-145: `werkmeister pr open` prints a `<pr-created>URL</pr-created>` line for each PR it opens, so the Claude desktop app counts the session as the opener and `set_monitor` with `auto_fix: true` is allowed. Rule 5 in the generated `pr-rules.md` now says: when `set_monitor` is refused, don't retry; ask the person to turn Auto-fix on from the PR bar, and don't rely on `get_status` to confirm it.

## 0.44.3

### Patch Changes

- 65e4060: SW-118: the PR gate now tests a branch's own container settings. When the branch's `.werkmeister/services.yaml` renders a touched service differently from the workspace `compose.yml` (a new `environment:` entry, `node_modules_volume`, image, …), `pr gate` / `pr open` start that service from a gate-only `compose.gate.yml` rendered from the branch, run its tests there, then recreate it from `compose.yml` (or stop it, if it wasn't running). Before, the tests ran in containers built from the machine registry, so such changes were never tested.

## 0.44.2

### Patch Changes

- ff1cff8: SW-109: when `pr open` (or any lifecycle move) can't read the issue, it retries the read once, and if that fails too the warning now gives the reason (Jira's HTTP status and message, the network error code, the MCP fallback, or `gh`'s error) and the `werkmeister issue update <ref> --status … --comment …` command that makes the move by hand. `werkmeister issue view` prints the same reasons when it can't read an issue.
- 09d62c8: SW-115: the shipped `mcp-client` archetype no longer projects the `werkmeister` MCP server into a workspace's `.mcp.json`. That file is shared by host and container sessions, and the entry's `http://host.docker.internal:3002/mcp` only resolves in a container, so every host session hit `ENOTFOUND` on start. Host sessions get the same server from the `werkmeister` plugin. The next `init-workspace` prunes the entry from existing workspaces. A container agent opts back in with an archetype of its own (`docs/users-guide.md`, edit 3).
- c380936: SW-120: the Open PRs tab searches the org from `overrides.github_org` (default: the workspace repo's owner) instead of the stale `sandbox` owner, and fails with a message naming that setting when no org is known rather than searching all of GitHub.

## 0.44.1

## 0.44.0

## 0.43.0

### Minor Changes

- 3bd6bf5: SW-104 ready work: `werkmeister issue ready [--project <name>] [--json]` lists a project's open work in priority order, from its board's ready column in board rank when it has a board, else the scope's open issues. Issue trackers gain `listReady(board?)`. The `next-wave` skill moves into the werkmeister plugin and reads its tickets from `issue ready` on a machine with projects.
- 75bdd3d: SW-108: a post-mortem comes before close-out. `close-out` (CLI, MCP, pane, VS Code) refuses while the workspace has no `postmortem.md`, unless `--skip-postmortem "<reason>"` (MCP `skip_postmortem`) gives a reason, which goes in `closeout.md`. The new werkmeister `postmortem` skill gathers the run's problems, agrees a change for each with the person, writes `postmortem.md` and turns each change into an SW issue, standards edit or memory entry. The ICM route table, propose and spike checks, `pr-rules.md` (ICM and JIT) and `w9r-pr` send agents there before close-out, and the handoff commits `postmortem.md` to the record branch.

## 0.42.0

### Minor Changes

- ba48455: SW-105: the `/workspaces` pane's cards group their buttons by what they act on, one labelled row each: `session` (⇆ Open beside, which replaces ↗ Continue in Desktop and falls back to opening the session in place when the app won't split it; Continue in Terminal / VS Code; ＋ New session; 📌 Pin), `containers` (Up / Resume, Stop, Pause, Restart, Down, then Logs and Open feature ↗ while they run) and `work` (Refresh PRs, Open issue ↗, Close out, Abandon…). The `⋯` menu is gone. Logs opens a Terminal window following the containers' logs (new `followLogsInTerminal` in werkmeister-core). The dashboard, MCP App and VS Code are unchanged.

## 0.41.0

### Minor Changes

- 810e41b: SW-104: projects. A `projects:` map in `~/.werkmeister/config.yaml` names tracking strategies — a tracker (Jira project key, or GitHub org and optional repos), an optional board, and its own `issue_statuses` — so one machine can work on a Jira-tracked product and a GitHub-tracked one. A workspace records its project as `project:` in `workspace.yml` (`--project` on `workspace` / `init-workspace`; the create form and wizard ask after the issue, defaulting to the project whose scope holds the ref, else `default: true`), and its issue link, status moves and `pr open` / ship updates go to that project's tracker. `config --check` names invalid projects; `connect` checks each project's tracker; `config` and `setup` keep `projects:` when they rewrite the file. A machine with no projects, and a workspace with no `project:`, behave as before.

### Patch Changes

- 2290eeb: SW-107: fragment detection puts a package's `typecheck` script before `test` in its detected test command (for pnpm, `pnpm --filter api run typecheck && pnpm --filter api test`), so a workspace's listed test commands fail on a TypeScript error the way CI does. This repo's own `cli`, `werkmeister-core` and `werkmeister-vscode` test commands now run `typecheck` too.

## 0.40.0

### Minor Changes

- 4fc26a8: SW-103: a workspace can create and track more than one PR per code repo. `werkmeister pr new <worktree> --slug <slug>` cuts a fresh branch from base after that worktree's PR merged and writes a draft `pr-<worktree>-<slug>.md` with a `worktree:` field; gate, open, status, adopt, close-out and the workspaces pane handle every PR file of a worktree. `pr open` refuses a branch name an earlier merged PR of the same worktree used. Existing `pr-<repo>.md` files behave as before.

## 0.39.0

### Minor Changes

- c0d2c42: SW-102: a machine with no Kubernetes cluster can now get a baseline.

  - **A new `baseline_upstream` key.** Set `baseline_upstream: "host:port"` on a service in `services.yaml`. Its `{service}` references and its generated `<SVC>_URL` / `_HOST` / `_PORT` then resolve to that address instead of `k8s-forwards`. Before, they threw an error (or the env vars were left out) when the service had no `k8s_forward_port`. The key wins over `k8s_forward_port`, and a service that declares it gets no forward. `status` reports it as `baseline`, and the fragment schema accepts the key.
  - **Baseline containers in `w9r-infra`.** Add `infra.baseline.<service>.image` to `~/.werkmeister/config.yaml`, pinned as `<image>@sha256:<digest>`; a tag-only image is refused. Optionally add `environment`. `connect` then runs the image in `w9r-infra` as `w9r-baseline-<service>`, reachable at `baseline-<service>` on the shared network. Point the service's `baseline_upstream` at that alias.
  - **Removing a baseline.** Its container keeps running until `down infra`.

  See _Without Kubernetes_ in `docs/topology.md`.

## 0.38.1

## 0.38.0

## 0.37.1

### Patch Changes

- 5b37069: SW-100: Caddy starts on a fresh clone, a git worktree or an npm install. The generated `features.json` was file-bound inside the read-only `proxy/ui` mount, so Docker needed a gitignored `apps/cli/infra/proxy/ui/features.json` to exist as the mountpoint, and only old checkouts with a stale copy had one. It now mounts at `/srv/features.json`, and the Caddyfile's `/__werkmeister/features.json` handle serves it from there. The next `connect` / `up infra` regenerates the Caddyfile and recreates Caddy on the new mount. A leftover `apps/cli/infra/proxy/ui/features.json` in an old checkout is no longer read and can be deleted.

## 0.37.0

### Minor Changes

- fa98c10: SW-95: the shared-infra stack no longer says "sandbox". The compose project is `w9r-infra`, the containers are `w9r-caddy` and `w9r-k8s-forwards`, and Caddy's volumes are `w9r-infra_caddy-data` / `w9r-infra_caddy-config`. The dashboard's Jaeger and RedisInsight links point at `*.w9r-infra.orb.local`. On a machine still running the old `sandbox-infra` stack, the next `connect` / `up infra` takes it down first (its containers hold the names and ports 80/443 the new one needs) and then starts the renamed stack, so the proxy restarts once. `down infra` takes the old stack down too. Its volumes are kept unless you pass `--volumes`. Leftover `sandbox-infra_*` volumes can go with `docker volume rm`. An opted-in RedisInsight starts with empty settings, because its volume moves to the new project. Caddy's data is safe to lose: certs are bind-mounted from `certs_dir`.

## 0.36.2

## 0.36.1

### Patch Changes

- 67637e6: SW-97: `werkmeister migrate` no longer tells the person to run an `infra` subcommand, which doesn't exist. The refusal while shared infra is running now names `werkmeister down infra`, and the success message names `werkmeister connect`. A new test fails the build if any backticked `werkmeister …` command in migrate's messages isn't a registered CLI command.

## 0.36.0

### Minor Changes

- 7fa838e: SW-93: the Docker-side names and default domains no longer say "sandbox". New containers carry `com.werkmeister.*` labels, compose projects and per-feature networks are `werkmeister-<feature>`, features join the `werkmeister-shared` network, the built-in build caches live in `werkmeister-<key>` volumes, and the sandbox repo's setup service is `werkmeister-install`. A workspace brought up before this keeps running under its old `sandbox-<feature>` project and `com.sandbox.local.*` labels: slots, `status`, `stop`, `restart`, `logs`, the VS Code tree and the idle reaper all still find it, and its next `up` takes the old project down (keeping its node_modules volumes) before starting the new one. `down` and `close-out` remove both. Caddy and k8s-forwards join both shared networks, and `cache prune` also reaches a leftover `sandbox-<key>` volume. A fragment still naming its setup `sandbox-install` gets the renamed startup script. The default `local_domain`/`remote_domain` are now `local.werkmeister.io`/`remote.werkmeister.io`; a machine whose `config.yaml` sets them (every `setup` run writes them) keeps its own. The X-Feature cookie, the `connect` tool links and the docs-site's allowed hosts (a new `{{local_domain}}` registry placeholder) follow the configured domain instead of a hard-coded `local.sandbox.com`. SW-11 removes the old-name fallbacks.
- 9dfc1cc: SW-92: `werkmeister migrate` moves `~/.sandbox` to `~/.werkmeister` and repoints every file that carries the old path: `config.yaml` values, `env.sh`, the `~/.zshenv` block, `services.yaml`, the pr-watch launchd agent (or crontab line) and each workspace's compose file. It refuses while a container that mounts the old home, or any workspace container, is running. A second run changes nothing. `--workspaces` also renames each workspace's `.sandbox/` to `.werkmeister/`, and `--check` reports without writing. Registry sync, `detect` and the pre-PR gate now read `<repo>/.werkmeister/services.yaml` first and fall back to `<repo>/.sandbox/services.yaml`. `detect` writes new fragments under `.werkmeister/`. Fragments can use `{{werkmeister_home}}` for the tool's home folder. This repo's fragment moved to `.werkmeister/services.yaml` and uses it, so **pull and rebuild the CLI before the next `registry sync`**: an older build skips the moved fragment. Docs, help text and generated text now say `~/.werkmeister`, with `~/.sandbox` named only as the legacy name.

## 0.35.5

## 0.35.4

### Patch Changes

- 8dd972e: SW-90: `close-out` is safe when two runs overlap. `closeOut` takes a per-workspace lock, so a second run says `close-out of '<name>' is already running` right away. A run that finds the folder already gone, at the start or by the `closeout.md` write, says the workspace is already closed out instead of throwing ENOENT. `sandbox close-out` without `--yes` and without a terminal refuses at once ("needs --yes when not run from a terminal"). Before, it read an empty stdin and exited 130 after the prompt with no message. Any no-TTY prompt that runs out of input now says so before it exits.

## 0.35.3

### Patch Changes

- e3c5ec9: The PR gate's on-demand start no longer asks compose for a service id only the branch registry knows: when a branch has renamed a service (e.g. `sandbox-core` → `werkmeister-core`) but the machine registry, and so `compose.yml`, still uses the old id, the gate starts the compose service that owns the same path, tests through it, and notes the drift with a pointer to `werkmeister registry` (SW-87).

## 0.35.2

## 0.35.1

### Patch Changes

- 6d24ff6: The PR gate's on-demand service start no longer aborts a cold workspace with `docker compose failed (exit 130)` (SW-86). The 300 s compose timeout was firing while `up -d --wait <svc>` waited on the setup container's install and build. Compose catches the timeout's SIGTERM and exits 130, which `runAsync` took for an ordinary exit. `runAsync` now reports any kill by its own timer as a timeout. `sandbox up` and the gate's service start get a 20-minute budget, and the timeout message states the real budget. A failed start also names the state the container was left in, e.g. `Failed to start cli (left created)`.

## 0.35.0

### Minor Changes

- 8666887: A spike workspace can now open a PR for a deliverable in a code repo, such as a write-up in `docs/research/` (SW-83). A template with no propose stage keeps its PR files in its last stage's `output/` (`stages/02_findings/output/pr-<repo>.md`), so `werkmeister pr gate`, `pr open`, `pr adopt` and close-out work for a spike the same as for any workspace. Spikes now get `_shared/pr-rules.md`, and the findings stage says when to write a PR file. A spike with no PR file closes out as before. A PR file can set `skip_exercise: <reason>` to skip the gate's exercise check when there is nothing to run. With no PR file, `pr gate` / `pr open` say which file to write, where the format is, and that the person approves it. The PR guard now denies only a real `gh pr create` at the start of a statement; the phrase inside quotes, a heredoc body or a grep pattern no longer trips it.

## 0.34.0

### Minor Changes

- 8c99ce9: Remove the SW-9 plugin-rename compatibility shims (SW-23). The old plugin path plugins/sandbox-tools, the link that let `CLAUDE_CODE_PLUGIN_DIRS` installs keep loading the plugin under its old path, is gone: point the setting at `.../plugins/werkmeister`. Generated permission rules no longer allow or deny the `mcp__plugin_sandbox-tools_sandbox-workspace__` prefix, and existing workspaces drop those rules on their next refresh. `.mcp.json` generation no longer deletes a leftover `sandbox` MCP entry from before the rename: remove it by hand if it is still there. `w9r setup` still retires an old `sandbox-tools@sandbox` install. The dashboard's old sandbox-connect tool was already renamed `connect` in SW-48 (0.21.0), so no new Cowork reinstall is needed; an artifact installed before 0.21 still calls the old name and needs `werkmeister:install-workspace-dashboard` run again.

### Patch Changes

- 157e9e8: Check `{@link}` references in core's comments with TypeDoc in CI, and fix the broken `resolveSandboxBin` link in `claude_cli.ts`.

## 0.33.2

## 0.33.1

## 0.33.0

## 0.32.0

## 0.31.0

## 0.30.0

### Minor Changes

- 62e969a: Pause and Resume a workspace (SW-70). `werkmeister pause` and the `pause` MCP tool freeze the workspace's running containers (`docker pause`, `-sandbox-install` included) and hold its Claude session: while `.werkmeister/paused.json` exists, the agent-state hook ends the turn at the next tool call and blocks new prompts. `werkmeister resume` and `resume` thaw exactly those containers, starting any stopped meanwhile, release the session and, when Pause cut a working turn, tell it to continue: headless through claude-send, a Desktop session through the Workspaces pane. Every card, `status` and `check-in` show `paused`, and a paused workspace is never a check-in candidate. `up` and `restart` refuse while paused; `down` ends the pause. The card bar on a running workspace is now `■ Stop · ⏸ Pause` with `↻ Restart` in ⋯; VS Code's Stop icon is now a square.

## 0.29.0

## 0.28.1

### Patch Changes

- cd828e1: SW-66: `createWorkspace` and `initWorkspace` take `build: false` to skip the image build, so the core suite's create test no longer leaves a crash-looping `demo-backend` container and `demo` slot on the real Docker daemon.

## 0.28.0

## 0.27.0

## 0.26.1

## 0.26.0

### Minor Changes

- 443da5d: SW-12: start an intercept from the Workspaces pane when Telepresence is installed but not connected.

  - **Snapshot.** `sandbox status --intercepts --json` gains `installed`: true whenever the binary is on PATH, connected or not. `available` keeps its meaning (the daemon answered). When installed but disconnected, the snapshot now carries the rows, every one `intercepted: false`.
  - **No daemon launch on a poll.** The intercept read runs `telepresence status` first and `list -i` only against a connected daemon. Before this, every poll's `list` implicitly connected, launching a user daemon each time.
  - **Pane.** Installed but disconnected, an interceptable service shows `Intercept`. Its confirm line adds "Connects telepresence (docker) first." The pane starts and leaves intercepts in docker mode (`connect --docker`), since it has no TTY for host mode's sudo prompt. Not installed still reads `intercepts unavailable`. A core older than this falls back to `available`.
  - **Two daemons.** Any unqualified telepresence call can start a host user daemon beside the docker one, and telepresence then refuses unqualified commands. Docker-mode connect checks, intercepts and leaves (detach, agent uninstall, quit) now pass `--use <context>-<namespace>-cn`. The snapshot reads whichever daemon is connected.
  - **CLI / VS Code.** `sandbox status --intercepts` prints "not connected — `sandbox intercept` connects first." plus the rows. `sandbox intercept --leave --docker-daemon` leaves through the docker daemon. The VS Code tree keeps a disconnected service interceptable, noting "telepresence not connected".

  Core API:

  - `InterceptState` gains `installed` and `namespace`; `InterceptsSnapshot` and `InterceptsResult` gain `installed`.
  - New `dockerDaemonName()`; `LeaveInterceptArgs` gains `dockerDaemon`.

## 0.25.0

### Minor Changes

- d4d5e01: SW-42: shared infra only when a workspace needs it.

  - **k8s-forwards.** `sandbox up` checks or restarts the shared k8s-forwards container only when a local service needs the cluster. A service needs it when it has a `k8s_deployment`, an environment value naming a `k8s-*` alias or a `{svc}` ref to a non-local service, or a non-local `depends_on`. A werkmeister-only `up` (cli, library or extension services) no longer touches it.
  - **Caddy.** `up` starts Caddy only for routed or cluster-backed workspaces. When Caddy is already running, `up` still reloads it.
  - **Network.** `up` and the gate's on-demand start create the `sandbox-shared` network when it is missing.
  - **jaeger and redisinsight.** They still start only from `sandbox connect` / `sandbox up infra`.
  - **Telepresence.** Leaving an intercept, whether with `sandbox intercept --leave`, the MCP `intercept` leave or `sandbox down`, now uninstalls the traffic agent of each workload no other intercept still uses. It quits the local daemons when no intercept remains. If the intercept list can't be read, it does neither.

  Core API:

  - new `needsCluster()` (config), `ensureSharedNetwork()` (caddy), and `releaseIdleTelepresence()`, `buildUninstallArgs()` and `buildQuitArgs()` (telepresence);
  - `UpResult.caddy` gains `"skipped"`.

## 0.24.1

## 0.24.0

### Minor Changes

- 61780d5: Per-workspace container vitals (SW-41). `sandbox status`, the Workspaces pane and the VS Code tree show each workspace's CPU and memory (one stats sweep, every 30 s in the pane and the tree), when its containers started and by what (`up`, `gate`, `restart` or `person`, from `.werkmeister/starts.json`), and a crash-looping container as an error with its last log line, within one 5 s poll. The pane and the tree also show a host line: load average and the total CPU of feature containers. Core: `WorkspaceStatus` gains `started` and `crashLoops`, `sandbox status --json` gains `host` and per-feature `cpu_percent`, `mem_mib`, `started_at`, `started_by` and `crash_loops`, and new `getWorkspaceResources()`.
- 1ed01fe: SW-54: the dashboard and MCP App workspace card gains `↗ Continue in Desktop` and `＋ New session`, the top bar gains `＋ New workspace` (the MCP App list opens the create form in place), and the list gains a `☐ Focused only` filter. `claude-resume` takes `new: true` to open a fresh Terminal session.

### Patch Changes

- 138b15e: Create form (SW-51): Work type and Workflow are preselected on every GUI, labels drop the terminal hints ("blank to skip", "Enter for default") and follow docs/ui-spec.md, VS Code's New Workspace runs the wizard from the workspaces root instead of ~, and the terminal wizard requires at least one service or repo.
- e132f03: SW-65: the `check-in` MCP tool reports each workspace's `lifecycle` and `prs` (repo, url, status, `release`), and names the shipped or abandoned workspaces with no Claude turn working as `readyToClose`. Before reporting, it ships merged PRs a release tag now contains, with the same rule and code as `werkmeister pr status` and no `gh` call.

## 0.23.0

### Minor Changes

- f9017c7: The dashboard, the Cowork artifact and the MCP App show the handoff workspace card, rebuilt in React in `werkmeister-ui` (SW-53). Each workspace is one always-expanded card: the agent chip (solid amber only for `● Needs you`, with the last question), the work type and task title, the issue, then Containers, PRs (state badge, dashed for Draft, and CI), Workflow (stage pips or the lifecycle step) and Agent rows. The action bar shows the primary action and two secondaries; the rest are in `⋯`, which also opens Chat, Usage and Logs. Close out and `✕ Abandon…` confirm inline in the footer, and Abandon needs a reason; "Click again to confirm" is gone. The page gains a loading skeleton, a restyled top bar, a Needs-you filter and a legend. The new tokens (`tokens.css`, light and dark) replace the old palette, with Barlow and IBM Plex Mono inlined as woff2, so no font is fetched.

  `listWorkspaces()` (and the `list-workspaces` tool) adds `task`, `workType` and `lifecycle` to each workspace. `RepoPr` adds `draft`, and `workspace-prs` now declares `ci`, `failingChecks` and `draft`. The `logs` tool returns its lines as `output` in its structured content too.

## 0.22.0

### Minor Changes

- 3f0542a: `stop` and `restart` for a feature, for infra and for Caddy now go through the Docker Engine API instead of `docker compose stop`/`restart`. Containers are handled in `depends_on` order: dependents stop first, and dependencies start first. `restart` no longer re-runs a finished setup container. A failure names the container and the daemon's message. `composeStop`, `composeRestart` and `stopCaddy` are now async (SW-60).

### Patch Changes

- 95598c3: `werkmeister logs`, the MCP `logs` tool and the VS Code logs pane read container logs from the Docker Engine API instead of running `docker compose logs` (SW-61). The output is the same: compose's `name | ` prefix, coloured per service, coloured only onto a terminal for the CLI and always in the pane. An unknown service prints `no such service: <name>`. A followed tail now picks up containers that start or restart after it began. The VS Code pane no longer needs `docker` on PATH, so it works from a VS Code launched from the Dock. `composeLogsStream` returns a `{ stop(), done }` handle instead of a `ChildProcess`, and loses its `env` parameter; `composeLogsArgs` is gone.

## 0.21.0

### Minor Changes

- eb040c0: `werkmeister pr gate` starts one container for a touched repo that has none running, runs the tests through it, and stops it again, pass or fail. Containers that were already running are left alone. compose.yml now also lists the checked-out repos' other services behind the `on-demand` profile, which a plain `up` skips. `stop` and `down` include that profile. The gate's baseline check covers only api/web services. A workspace no longer needs every service listed to pass the gate (SW-34).
- 5f85354: Agent state tells Done, Needs you and Working apart (SW-46). Every workspace now gets a `werkmeister hooks agent-state` hook on UserPromptSubmit, PreToolUse, PostToolUse, Notification, Stop and SessionEnd. The hook records `{state, at, question?}` in `.werkmeister/agent-state.json`. `getWorkspaceStatuses()` returns `claude.agent` (`working` · `needs-you` · `done` · `idle`), `claude.at` and `claude.question` in place of `claude.waiting`, and falls back to the transcript tail when a workspace has no state file yet. Existing workspaces pick up the hooks on their next `werkmeister up`. The workspaces pane and the dashboard show `◌ Working`, `● Needs you` and `✓ Done`, so a finished run no longer reads "waiting for you".

## 0.20.0

### Minor Changes

- 002e00f: Every generated workspace container gets a CPU limit (`cpus` 1.0, 2.0 for setup services such as sandbox-install), overridable per service, setup service or `extra_services` entry with `cpus:` in services.yaml. `werkmeister stats` and `werkmeister optimize` show each container's CPU limit (SW-40).

## 0.19.0

### Minor Changes

- 1e7d8a7: `werkmeister setup` offers to schedule `werkmeister pr watch` every 10 minutes (launchd on macOS, crontab elsewhere); `werkmeister pr watch --install` / `--uninstall` add or remove it. Logs go to `~/.werkmeister/pr-watch.log` (SW-14).

## 0.18.0

### Minor Changes

- 6f712a9: `getWorkspaceStatuses()` returns every workspace-card field: ICM `stage`, JIT `phase`, `autonomous`, `autoStop` and `lastActivity`, next to the existing per-service health and `model`. `getWorkspacePRs()` returns `ci` (`pass` · `running` · `fail`) and `failingChecks` per PR from `statusCheckRollup`. New exports `icmStage()` and `ciOf()`; the pane now reads the stage from core (SW-47).

### Patch Changes

- bd22bce: The Workspaces pane and the VS Code tree no longer show an intercept control on local-only services such as CLIs and libraries, which Telepresence can never intercept. `sandbox status --intercepts --json` has a new `remote_services` list, present whether or not Telepresence is available, naming the registry services that have `k8s_deployment`, `k8s_namespace` and `k8s_port`. Remote services keep every state they had, including a disabled control when `k8s_port_name` is missing.
- 3936ebd: `sandbox pr watch` now resumes terminal sessions that ran `sandbox pr open` from a code worktree or other subfolder. `pr open` records the session's start folder (`session_cwd`, from its transcript), and delivery looks the session up and runs `claude -p --resume` from there. It still never falls back to another session.
- 9420fd0: The built-in compose fallback now names feature containers `<feature>-<svc>`, as the template does, instead of `sandbox-<feature>-<svc>`. Both paths and the PR gate's container lookup share one `containerOf(feature, svc)`, so a workspace generated through the fallback has containers the gate, restart lines and allow rules can find.

## 0.17.1

## 0.17.0

### Minor Changes

- 5ba6593: The workspaces MCP server has a new `check-in` tool: the check-in skill's triage in one call. It returns every workspace's labels, container and Claude state, proposed stage gates, and whether its transcript changed since the last check-in, filtered by `skip` / `focus`, plus the `candidates` that need a courier, and marks the check-in time in `<root>/.check-in-last`. It returns plain JSON, so a check-in no longer renders the workspaces table inline the way `list-workspaces` does.

## 0.16.0

### Minor Changes

- 844ccbf: The workspace's issue now moves by itself as the work does (SW-27, SW-24). `sandbox issue start`, run by the first ICM stage and JIT's `sb-research`, moves it to In Progress. `sandbox pr open` moves it to In Review. `sandbox pr status` moves it back to In Progress when a review asks for changes or a PR closes unmerged, and to Done once the work ships; close-out is the safety net. `close-out --abandon` comments the reason, applies `abandoned` when configured, and on GitHub closes the issue as not planned. Configure the statuses with `overrides.issue_statuses: { in_progress, in_review, merged, done, abandoned }` (null skips a point); `issue_review_status` and `issue_done_status` still work. Moves are forward only, post a comment naming the trigger, and a tracker refusal is a warning that never fails a stage, PR open or close-out. On GitHub, a `status:` label replaces the issue's other `status:` labels.
- 70125e3: Service containers of type `cli`, `library` and `extension` now idle by default (SW-32): `sleep infinity` under `init: true`, `restart: on-failure:3`, and no always-passing healthcheck, so an idle workspace uses almost no CPU or memory and `sandbox stop` returns fast. Their `command:` watchers run with `sandbox up --dev` (or `SANDBOX_DEV=1 docker compose up -d`). A service that depends on one of them waits for `service_started`. `sandbox up` now regenerates a `compose.yml` that predates the current template or registry instead of only warning, so existing workspaces drop their watchers on their next `up`. The generated ICM reload lines say to `docker exec` into idle services rather than restart them.
- 39eb67a: Feature containers no longer keep running after a PR (SW-39).
  - `werkmeister pr open` stops the workspace's feature containers once a pass opens a PR and nothing in it failed. `werkmeister pr status` does the same when it records a PR as merged or shipped. Slot and volumes are kept, so `werkmeister up` resumes.
  - The new `werkmeister stop --idle <minutes> [feature]` stops each feature nothing has used for that many minutes. Use means a busy Claude session in the workspace (or one that became idle less than N minutes ago), a container started in that time, or a gate `docker exec`, which the gate now records in `.werkmeister/last-exec`.
  - Every PR watch pass, from the werkmeister mod's timer or from `werkmeister pr watch`, ends with one reaper pass. Its N comes from `overrides.idle_stop_minutes`: 30 by default, `0` for off.
  - `auto_stop` is now on by default for `autonomous` workspaces, and `auto_stop: false` still turns it off. The create form's unticked box no longer writes `auto_stop: false` into a new workspace.

### Patch Changes

- fef4b99: Docs sweep for the Werkmeister rename (SW-10). The README and `docs/` now call the tool Werkmeister, show `werkmeister` (or `w9r`) in every command, and use `~/.werkmeister` and `<workspace>/.werkmeister/`, with a note that the old `~/.sandbox` and `.sandbox/` are still read. The clone steps no longer `cd sandbox`. No behaviour change. The `sandbox` bin, `SANDBOX_*` variables, container names and a repo's `.sandbox/services.yaml` fragment keep their names.
- 07e7d18: The workspace router row for a merged or released PR now says to run `sandbox pr status`, then ask the person before `sandbox close-out`, instead of reading like permission to close out right away (SW-13). The ICM propose-stage contract and JIT's `sb-pr` skill use the same wording. Existing workspaces get it on their next `sandbox init-workspace`.
- 8b4a73d: `sandbox pr gate` (and `pr open`) now tests a branch with its own `.sandbox/services.yaml` fragment: the gated repo's `test:` commands and path mappings come from the worktree, every other repo and the `services.local.yaml` overlay as `registry sync` builds them. A PR that renames packages and updates its own test filters can pass its gate without a machine-wide override, and the shared `~/.sandbox/services.yaml` is not touched (SW-25).
- 65ff7f9: `werkmeister up` no longer fails when the kube context exists but its cluster is switched off. The k8s port-forwards are skipped with a warning when the API server doesn't answer, so features that need nothing from the cluster come up normally (SW-28).

## 0.15.0

### Minor Changes

- f85e6af: Rename the Claude Code plugin `sandbox-tools` to `werkmeister` and its marketplace `sandbox` to `werkmeister` (install id `werkmeister@werkmeister`). The seven `sandbox-*` skills drop the prefix (`/werkmeister:diagnose`, `:workspace`, `:feature-test`, `:status`, `:caddy-reload`, `:routing-test`, `:starting-prompt`). The plugin's MCP server `sandbox-workspace` is now `workspaces` and runs `w9r dashboard`, so its tools are `mcp__plugin_werkmeister_workspaces__*`. The headless registry server `sandbox` is now `werkmeister`, and its tools drop the prefix (`sandbox-up` is `up`, `sandbox-status` is `status`, `sandbox-workspace` is `workspace`, and so on). The dashboard's `sandbox-connect` tool keeps its name.

  An existing install does not move by itself. Run `w9r setup`: it installs the new plugin, then removes `sandbox-tools@sandbox` and the `sandbox` marketplace (`w9r setup --check` flags the old one). `plugins/sandbox-tools` stays as a link to the new directory for one release, and generated permission rules allow both the old and new tool prefixes for one release. Manual steps, including Claude Desktop, are in `plugins/werkmeister/README.md`.

## 0.14.1

## 0.14.0

### Minor Changes

- 6ff0f46: The Caddy feature selector is now served at `/__werkmeister` (SW-8). `/__sandbox` keeps working as an identical, deprecated alias until SW-11 removes it. The `X-Feature` cookie and header are unchanged.
- 99a2303: `sandbox pr open` no longer moves the issue to a hardcoded "In Development". It moves it to `overrides.issue_review_status` from `~/.sandbox/config.yaml`, defaulting to "In Review", which matches the usual To Do → In Progress → In Review → Done workflow. On GitHub, the label of that name is added as before.
- 7e0a144: Werkmeister rename, config side (SW-7): the tool now reads `~/.werkmeister` and each workspace's `.werkmeister/` first, falling back to `~/.sandbox` and `.sandbox/` when the new directory is missing. Nothing is moved, so existing installs and workspaces keep working unchanged. A fresh machine gets `~/.werkmeister`, and a new workspace gets `.werkmeister/`, along with generated docs that name it. Every `SANDBOX_*` variable the tool reads now also accepts a `WERKMEISTER_*` name, which wins when both are set. The names the tool exports (env.sh, compose and container env, `.env`, the generated MCP config) stay `SANDBOX_*` for now. The VS Code extension's `sandbox.root`/`sandbox.binPath` settings are now applied as `WERKMEISTER_ROOT`/`WERKMEISTER_BIN`, so they still beat an inherited env var.

### Patch Changes

- acf3e20: The GitHub repository is now `jbbz-sandbox/werkmeister` (SW-10). The package's repository URL, the sandbox-tool issue repo in generated issue-filing guides, the plugin marketplace source written by `setup`, the schema `$id`s and the docs all point there. GitHub redirects the old `jbbz-sandbox/sandbox` URLs, so existing clones and links keep working.

## 0.13.0

### Minor Changes

- 0853f96: Narrow the `autonomous` permission rules to the workspace's own feature. `Bash(sandbox|docker|npm|gh:*)` and the whole sandbox-workspace MCP server give way to per-command rules (`sandbox up|restart|logs|test <feature>`, `docker exec|logs|restart <feature>-<svc>`, `npm ci|run|test`, read-only `gh` and MCP tools), and a recorded `permissions.deny` blocks `sandbox proxy-reload|down|remove-workspace`, `docker stop|rm`, `npm publish|link` and global installs, `gh pr merge`, and the cross-workspace MCP tools. Rerunning `init-workspace` or `sandbox up` replaces the old rules.

## 0.12.0

### Minor Changes

- e12539a: PR callbacks (#236): `sandbox pr open` records the Claude Code session that opened each PR (`session`, plus `host_session` in the desktop app), and that session is told once when the PR merges, ships or closes. Desktop sessions are reached through the app by the sandbox-tools mod, which checks every 10 minutes; terminal sessions are resumed headlessly by the new `sandbox pr watch` (run it from cron). It never merges or closes out.

## 0.11.0

### Minor Changes

- 0f2892d: Workspaces now get `compose.yml`, the Compose v2 preferred name, instead of `docker-compose.yml` (#224). An existing workspace's file is renamed on the next `sandbox init-workspace` or `sandbox up`; until then `down`, `logs` and `close-out` still read `docker-compose.yml`, so a running stack is never orphaned (Compose keys it by project `name:`, which is unchanged).

## 0.10.1

### Patch Changes

- db54e57: `sandbox up` no longer exits mid-run with Node's "unsettled top-level await" warning while waiting for restarted k8s port-forwards. The redis/postgres probe now treats a peer that hangs up without replying (Docker's port proxy before the tunnel binds) as down instead of waiting forever, so the wait either sees the forwards return and goes on to start the containers, or fails with `FORWARDS_NEVER_READY` (#207). `sandbox status --k8s` and the dashboard's forwards check share the probe and can no longer hang the same way.

## 0.10.0

### Minor Changes

- 93adb9a: Close-out is the one end-of-workspace verb (#160). `sandbox close-out <ws> --abandon "<reason>"` ends a workspace whose work won't ship: it records the reason, leaves the issue, pushes every branch and keeps them, then removes the workspace. Both outcomes list terminal Claude sessions still open in the workspace. The pane shows one end button per card: ✓ Close out once shipped, otherwise ✕ Abandon… with a reason field. After a close-out, the pane and the `close-out` MCP tool archive the workspace's desktop sessions. The `remove-workspace` MCP tool, the pane's ✕ Remove and VS Code's Remove Workspace are gone; VS Code has Close Out Workspace. `sandbox remove-workspace` still works for one release but prints a deprecation notice.

  `closeOut(name, opts, deps)` now takes `{ abandon }` as its second argument, and `deps` moves to the third.

### Patch Changes

- ca13ea7: Shared-infra `docker compose` calls now pass `-p sandbox-infra`, so a caller whose env sets `COMPOSE_PROJECT_NAME` (every workspace container) no longer addresses the shared stack as its own project, which used to report k8s-forwards unhealthy and then fail restarting it. `sandbox up`/`down`/`stop`/`restart` run inside the target feature's own container now refuse with `INSIDE_OWN_CONTAINER` instead of killing themselves with exit 137 (#198).
- 5247bbc: An aborted stats collection now cancels the container stats requests in flight instead of waiting out a host-wide snapshot, so it stops right away however many containers are running, and the `stats-collect` aborted-run test no longer times out on a loaded host (#182).

## 0.9.1

### Patch Changes

- 4d0219c: `sandbox close-out` and `sandbox remove-workspace` now remove the workspace's per-feature Docker volumes (`docker compose down --volumes`) when they delete it, instead of leaving `<feature>-node-modules` and `<feature>-tools` behind. Plain `sandbox down` still keeps them.

## 0.9.0

### Minor Changes

- 5d23026: `sandbox pr gate`: a repo's registry `repo:` block can list `no_service_paths` (e.g. `docs`, `.changeset`, `README.md`); changes under them touch no service, so a docs-only PR no longer needs `skip_tests` for every service. The sandbox repo declares `docs`, `.changeset`, `.gitignore` and `README.md`.

### Patch Changes

- bc09b75: An ICM workspace's tracked `_shared/standards.md` no longer holds machine paths: each row reads `<standards_dir>/<module>/STANDARD.md`, with a line saying `sandbox standards check` prints that root and `sandbox setup` grants Claude Code read access to it. Opening the record on a machine with a different home dir or `overrides.standards_dir` no longer makes `sandbox skills check` report the file as drifted. Existing workspaces get the portable form on their next `sandbox skills sync` (#163).
- 100e350: `sandbox up` now regenerates `<workspace>/.sandbox/supergraph-config.yml` on every run, not only when the slot changes, so a stale copy is removed when the registry has no GraphQL subgraph (#120).

## 0.8.0

### Patch Changes

- 88430c7: `sandbox init-workspace` no longer adds the current template's stage dirs beside an older ICM layout. In a workspace whose `stages/` holds dirs the current template does not render (e.g. `03_verify`/`04_ship` from before the rename to `03_exercise`/`04_propose`), init now warns and leaves `CLAUDE.md`, `CONTEXT.md`, `_shared/` and `stages/` as they are, and `skills check`/`sync` leave them alone too. Services are still reconciled into `docker-compose.yml`, `.env` and `.sandbox/sandbox-context.md`. To regenerate the pipeline from the current template, move `stages/` aside and rerun (#149).
- e40578c: `generateSupergraphConfig` no longer creates an empty `<workspace>/.sandbox/` when the registry has no GraphQL service and there is nothing to write (#119).

## 0.7.0

### Patch Changes

- 5f1c77f: `sandbox pr open` no longer fails to move a GitHub issue to "In Development" when the repo has no such label. The GitHub tracker now runs `gh label create <status> --color 1D76DB --force` before adding a status label, so the label is created when missing and left as is (same color) when present (#156).

## 0.6.0

### Patch Changes

- 4485440: `SANDBOX_FEATURE` is no longer read as the `feature` input. Every workspace container exports it as its own feature name, so a workspace created or inited from inside one was prefilled with that name. Pass `--feature` or set `feature:` in `workspace.yml` instead. The `sandbox-install` setup service now runs `npm ci`, so `sandbox up` no longer rewrites `package-lock.json`, and the compose-logs smoke test targets its own workspace's stack (#148).

## 0.5.1

### Patch Changes

- 0bb624c: `discoverRepos` and `repoDirs` now share one rule for which workspace dirs are repos: dot-prefixed dirs are skipped and symlinked dirs count. Before, an icm workspace with a dot-prefixed or symlinked repo dir reported drift in `sandbox skills check` that `sync` could never clear (#110).

## 0.5.0

## 0.4.0

### Minor Changes

- `sandbox setup` asks for the issue tracker (`overrides.issue_tracker`: `jira` or `github`). With `github`, issues are per repo and the tracker spans every repo in the services registry under `github_org`: `sandbox workspace` asks for a GitHub issue (`repo#n`, `owner/repo#n` or an issue URL; `--github-issue`) instead of a Jira ID, `CLAUDE.md` links it, and the issues guide sends app-code issues to those repos' issues. With `jira`, the issues guide sends them to the workspace ticket's Jira project. Jira links now use `jira.base_url` instead of a hardcoded site.
- The `sandbox workspace` terminal wizard now renders from the same RJSF form schema as the browser form and MCP UI, so every surface shows the same fields, choices and validation. Local-service choices are listed under the repo that owns them in both the wizard and the create form. Removed `--print-prompts` and `--print-form-schema` from `workspace` and `init-workspace`; the form schema is built in-process by `getFormSchema`.
- Generated workspaces include an issue-filing guide — `_shared/issues-report.md` for icm, `.sandbox/issues-report.md` for jit — routed from `CLAUDE.md`. Every issue has a type (bug | feature | task) that sets its GitHub label (`bug`, `enhancement`, `task`) or Jira issue type (Bug, Story, Task) and its body template. Bugs this workspace's changes caused are fixed in place; bugs that were already there, and features or tasks outside the workspace's task, are filed on `jbbz-sandbox/sandbox` or where the app code's issues live.

### Patch Changes

- `init-workspace` no longer treats plain directories (ICM `_shared/`, `stages/`) as repo worktrees when the workspace root is itself a git repo. Before this, it refused with "Refusing to remove worktree(s) with uncommitted changes" or tried to remove them, and it gitignored them. A directory now counts as a repo only if it has its own `.git`. Rerun `sandbox init-workspace` to clean the stale `/_shared/` and `/stages/` lines out of the managed `.gitignore` section.

## 0.3.0

## 0.2.0

## 0.1.3

### Patch Changes

- `.sandbox/workspace.yml` gains a `context_strategy` field (`jit` or `icm`, defaulting to `jit`) that selects which context layer `init-workspace` generates and `up` refreshes. `sandbox workspace` and `sandbox init-workspace` gain a matching `--context-strategy` flag (env: `SANDBOX_CONTEXT_STRATEGY`).
- `sandbox skills`, `sandbox notes context` and `sandbox hooks gate` now dispatch through the workspace's `context_strategy` instead of assuming jit. `skills check`'s success line reads `Context layer fresh (<id>).`, and the "lags" hint now fires whenever the strategy's `check()` reports anything (previously only on drift). The MCP `sandbox-skills` tool returns `{ drift: string[] }` for `check` and `{ wrote: string[] }` for `sync`; `sandbox-hooks` now refreshes the workspace's context layer (jit: re-merge hooks; icm: remove sandbox-managed hooks) and returns `{ strategy: string }` instead of a hook file path. `sandbox-workspace`/`sandbox-init-workspace` gain a matching `context_strategy` argument.

## 0.1.2

## 0.1.1
