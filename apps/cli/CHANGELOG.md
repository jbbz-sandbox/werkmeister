# @jbbz-sandbox/sandbox-cli

## 0.153.0

### Minor Changes

- 508b658: The werkmeister daemon now keeps the list of wave sessions waiting to start, so a wave goes on starting after the session that ran `/next-wave` closes or the daemon restarts. `werkmeister budget starts add <workspace>... [--cap <n>]` hands the workspaces over in start order, and `remove`, `pause`, `resume` and `clear` change the list. `werkmeister budget status` and the workspaces pane show each one with the reason it waits. New in the SDK: `sessionStarts`. `/next-wave` no longer uses `start-rest.sh`, which is removed.

## 0.152.1

### Patch Changes

- 584c182: When a workspace's deny rule for a git option such as `--config` or `--output` refuses a command, the refusal now names the rule and the text that matched in most cases, and says what to do. That covers `--config` in a commit message and turbo's `--output-logs` in a loop beside `git`. The deny rules themselves don't change. Existing workspaces get it with the upgrade.
- b1d9839: `werkmeister workspace init --prune-context`, `workspace close`, `workspace abandon` and the run metrics no longer run git on a `.git` that is not the workspace's own. An agent or a container could replace it with one whose config runs a command on your machine, or that made `--prune-context` delete a file git can't restore. Close-out now refuses a code folder that is a standalone clone, has a replaced `.git`, or is on another workspace's branch: push what you need from it by hand, move or delete the folder, and close the workspace again.
- 2622195: On OpenCode, refine, the issue forms and `machine detect --assist` no longer start the MCP servers in your config.
- 57dc6bd: `machine detect --assist` on Codex reads only the scanned repo and system files, no longer the rest of your home folder, and its shell no longer sees your environment variables beyond basic ones such as `HOME` and `PATH`.
- 717af29: `werkmeister pr push` now lists the base's new commits in the packages your branch changes or depends on, so you can rebase before CI fails on them.
- 1fa79d8: A `werkmeister pr open` or `pr rebase` that is killed while it regenerates files no longer leaves its container running.
- eebed12: A PR status check that finds the PR merged no longer stops the containers under a running gate. A gate whose containers were stopped after a merge now says the PR has merged, instead of asking for a rerun.
- 76be592: `werkmeister pr thread --fixed` no longer refuses a commit you just pushed while GitHub still shows the PR's old head.

## 0.152.0

### Minor Changes

- 629f3f0: `werkmeister pr gate` can warn about a coverage drop before the PR opens. A repo turns it on with `coverage_check: { workflow: ci.yml, max_drop: 1 }` under `repo:` in `.werkmeister/services.yaml`. After the test rows, the gate compares each package's lines % with the `coverage-summary` artifact of main's nearest merge-queue run and names each package that fell by more than the limit. It never fails the gate, and says so when there is no baseline.
- d44c235: New suite for `werkmeister eval run`: `replay` gives the agent real werkmeister tickets that already merged, each started from the commit before its fix and scored with the fix's own tests. The agent's copy of the repo holds no later commit, and the ticket text is the one from before the work began. It needs network access and `pnpm`. Every eval session now runs without Claude Code's web tools.
- 7b93425: In a workspace, the Bash hook now refuses a `docker run` or `docker create` that would give the new container the Docker socket, and says why: `-v` or `--mount` of the socket or a folder that holds it, `--use-api-socket`, and `--volumes-from` a container that mounts it, `:ro` included. It also refuses `--volumes-from` when that container's mounts can't be read. Existing workspaces get it with the upgrade. See "Docker socket guard" in `docs/guardrails.md`.

### Patch Changes

- 5b7de69: `werkmeister pr gate` and `pr open` no longer say "can push" when the branch changes a GitHub workflow file and the `gh` login lacks the `workflow` scope, which makes GitHub refuse the push. The push row fails before the tests and names the command that adds the scope. When the scope can't be read, the row passes and says so.
- b3ef82f: `werkmeister pr gate` and `pr open` print a one-line reminder first when an agent runs them without `--detach`, since such a run stops when the session's background jobs do. A run in a person's terminal prints nothing new.
- 6443e36: A submodule added to a workspace's git index while werkmeister commits the workspace's record can no longer run a command on the host. What someone stages in the workspace meanwhile stays staged. Nothing is committed, and the message says why, when another git holds the index lock for over 2 seconds, or when someone commits in the workspace while werkmeister commits everything there. Close-out keeps the workspace when a tracked file changed after it was committed.
- 06ab10b: When a workspace has the same name as one of its code repos, a record commit and `werkmeister workspace close` now refuse that repo's worktree posing as the workspace's own `.git`. A workspace made before `overrides.workspace_repo` changed still commits and closes out in its old record repo.
- a9976dd: Writing a field to a PR file or a decision note no longer fails, or drops other fields, when a value or comment in its frontmatter contains `---`. `werkmeister pr hold` and `werkmeister pr thread --ask` now keep `---` in your text instead of turning it into a dash.

## 0.151.0

### Minor Changes

- c9c23e0: `werkmeister standards check` now exits 1 when a relative link in a standard points at nothing or leaves its repo; before, it only warned. In `checkStandards`, the message moves from `warnings` to `errors`. If the check starts to fail for you, pull your standards repo or fix the links it names. It also reads links as GitHub does: URL-encoded targets and targets that start at the repo's root with `/` resolve, and a link after an odd backtick or a code block in a list is no longer missed. Generated `w9r-*` skills now read every relative link from the standard's own folder, and leave `#anchor` and `mailto:` links as they are.

## 0.150.0

### Minor Changes

- 133db32: New `werkmeister eval run <suite> --cap-usd <n>` gives a real Claude Code agent a fixed set of small tickets in throwaway workspaces and scores each run: whether the ticket was done, how the gate and the process went, which standards were followed, and tokens, cost and context. `werkmeister eval compare <a> <b>` prints what changed between two runs. `werkmeister pr gate --json` and the `workspace-pr` tool now also list every check in `gates`.

### Patch Changes

- 03b2dbd: Token, turn and cost figures count each Claude Code response once. A response written to the transcript as several lines was counted once per line, so the new figures are lower than before and don't compare with older ones.

## 0.149.0

### Minor Changes

- c4c9832: `harness:` in `~/.werkmeister/config.yaml` picks the agent CLI for calls with no workspace: refining a prompt, filling the create form from an issue, `machine detect --assist` and PR reconcile. Claude Code stays the default. Codex can do all of them, and OpenCode all but PR reconcile. `machine setup` asks for it when Claude Code is not on PATH and another harness is. The Claude Agent SDK is now an optional dependency, so `npm install -g werkmeister --omit=optional` leaves it out. Values that `--assist` fills in are now marked `# inferred by --assist:` instead of `# inferred by Claude:` (SW-1539).
- 18b9769: Follow relayed agent sessions in VS Code's Agents window, read-only. Run `werkmeister daemon ahp-url` and paste the address it prints into "Sessions: Add WebSocket Host...". The window lists each session that runs through `werkmeister internal acp` in a workspace, with its branch and pull requests, and shows its conversation live. The address holds a token that only reads these conversations; `--new-token` replaces it. Restart an editor session that was already running, so that the end of its turns shows.

  Reading a workspace's pull requests now refuses a `pr-*.md` that is a pipe or is larger than 256 KB, which could hang the daemon. Like any other malformed PR file, it keeps its workspace at `working` until it is fixed.

- ad8ad51: `werkmeister workspace context` and the `context.md` and `context.json` written at close-out now show what each session's first turn is made of: memory, other tools, skills and plugins, Claude Code's own instructions and project files, with the largest items. The total is measured; the parts are estimates from text length, and "Not recorded" holds the rest. `--json` lists every skill, tool and instruction file. The section holds names and sizes only (SW-1747).
- 14afbe7: VS Code: the commit review now opens inside the workspace's own card, and the separate Review section is gone (SW-1749). A card ends with a **Review commits** line, with how many commits you have reviewed, only when its branch has commits its base lacks. Click the line to open or close the list; it follows new commits by itself within a few seconds. The palette commands Refresh Review and Close Review are gone, since neither is needed any more. ‹, › and ✓ on the diffs work as before, and your ticks are kept. `docs/surfaces/vscode.md` describes it.

### Patch Changes

- 9b0273c: SW-1730: `werkmeister workspace init --config <file>` (or `WERKMEISTER_WORKSPACE_CONFIG`) no longer ignores `dev_links` and `env_vars` without a word. `dev_links` is saved to the workspace's `workspace.yml`, so it reaches `compose.yml` now and on every later run. `env_vars` stops the init before it writes anything, with a message that says where to put the values (`workspace new` has made the folder by then: fix the file, then run `werkmeister workspace init` in it): a secret in `~/.werkmeister/secrets.env`, a value that is not secret in the workspace's own `workspace.yml`, which is committed and pushed. If you set `WERKMEISTER_WORKSPACE_CONFIG` to a file with `env_vars`, move them before the next init.
- 2cc1984: SW-1731: werkmeister commits a workspace's record only when the workspace folder's `.git` is its own. If an agent or a container swapped it for another workspace's, or for a repo of its own, the record commit that `pr open`, `pr status`, `feature up`, `workspace init`, `machine migrate` and close-out make is not made, runs no git there, and says so. Before, such a commit could land on another workspace's branch, or run a command that repo's config named. Close-out deletes nothing in that case. A record commit and its push also leave submodules alone, so a command in a submodule's git config no longer runs. One gap is still open: a submodule added at the very moment of the commit can be missed (SW-1762). A record commit is refused when the record repo's `core.hooksPath` is a relative path (such as `.githooks` or Husky's `.husky/_`) or a folder in the workspace, since the workspace could then run its own hooks on your machine: set it to a full path outside the workspaces.
- 4113e3c: SW-1732: `werkmeister pr rebase` now regenerates files in a private folder under `~/.werkmeister` instead of one inside the workspace. At each commit it checks that this folder has not become a link to another folder, before the build and again before the commit. If it has, the rebase stops, the branch stays as it was, and the message names the link. Before, a link planted during one commit's build could send the next build, or the commit, into another repo.
- 643b985: SW-1733: `werkmeister pr thread` refuses a pull request that comes from a fork, also when the fork's branch has the same name as the workspace's own. `pr hold` already did. Before, it could reply to and resolve a review thread on someone else's pull request.
- d122b86: ICM contracts: when a fix adds a "this didn't happen" result, the bugfix reproduce stage's caller list now also names each message a caller prints that assumes it did happen, up to the CLI command's closing line.
- 9463ef3: SW-1736: `werkmeister pr push` on a PR held by `pr hold`, and `werkmeister pr hold --done` after a plain `git push`, now wait, for up to 60 seconds, until GitHub shows the pushed commit on the PR, then mark it ready. Before, they could mark the PR ready first, and the automated review of the fix was skipped. When GitHub doesn't show the commit in time, the PR stays a draft and the command prints how to mark it ready. The PR rules now say that a skipped review on a PR that is no longer a draft has to be started again.
- 57f710d: ICM contracts: when a change adds or edits an instruction for agents, the feature research and bugfix reproduce stages now search all generated text and hook messages for what it is about. They list each line that says the opposite, and each case the new text matches or leaves out.
- 83ea7d1: SW-1738: rule 5 of the generated PR rules now tells the session to read the automated review's summary comment and the unresolved threads for its commit before it runs the gate. It also says that a green check whose summary reads "stopped before it finished" is not a review. Before, a finding that was only in the summary could go unread.
- cf5601d: `werkmeister standards check` and `standards match` no longer hang on a `--tree` whose symlinks loop, in a `with-fixture-workspace` run or an autonomous workspace, nor does `match` on such a `--repo` in a `with-fixture-workspace` run. The folder is refused at once, like any other that holds a symlink (SW-1741).
- 9336d81: ICM contracts: when a change passes files or text from another repo, a workspace or a config file to a program or agent on the host, the review step's brief now asks for each value and what it can control there. Each one that is not refused is a Must fix.
- 055c458: SW-1745: the review message from `werkmeister pr watch`, and `werkmeister pr hold` itself, now name the step that fits the change: for a new commit, `git push` and then `werkmeister pr hold <repo> --done`; for a rewrite (an amend, a fold, a rebase), `werkmeister pr push`. Before, they named `pr push` first, which refuses a new commit.
- 20b6ce3: SW-1746: when a check fails while other jobs of its run are still going, `werkmeister pr watch` now reads that job's own log, so the message shows the failure instead of only a link. The excerpt names the failed tests first and leaves out passing tests that have "fail" or "error" in their names.
- 0b14e9a: ICM contracts: when a change looks something up and acts on the answer, the feature spec stage now lists each thing the lookup can return, unknown included, with the result and a test for each.
- baec914: SW-1751: when a repo has git's `extensions.worktreeConfig` option on, `werkmeister pr hold`, `pr push`, `pr thread`, `pr autosquash` and `pr rebase` still refuse, and now say how to turn it off and what to check first. They no longer say that the folder is not one of the workspace's worktrees, which was not the problem. `werkmeister pr gate` and `pr open` warn about the option before a pull request needs one of these commands; the gate still passes.

## 0.148.0

## 0.147.0

### Minor Changes

- ed18eb3: SW-1682: a standard can ship its own eval cases, in `<domain>/eval/<case>/`: a task, a check made of patterns, and good and bad samples. `werkmeister standards check` fails a case that does not parse, or whose check can't tell the good samples from the bad ones. It calls no model and runs no code from the tree. A standards tree with no `eval/` folder is checked as before.

## 0.146.0

### Minor Changes

- e309420: SW-1644: `werkmeister internal acp` now sends the daemon the conversation of a session inside a workspace, not only a status line: prompts, replies, tool call titles and states, and permission requests with their options. File contents, tool input and tool output are not sent. The daemon keeps it in memory only, up to 512 kB per session and 32 MB in all, and serves it on `GET /api/acp/conversation`, so a client that joins late sees the conversation so far. A workspace token reads only its own workspace. To turn it off, set `acp_conversation: false` in `~/.werkmeister/config.yaml`. The VS Code cards are unchanged. The daemon also no longer quotes a request body that is not valid JSON in its log or its reply.

### Patch Changes

- b287102: The hook that stops a workspace session from reading your `~/.werkmeister` now also refuses `rg -u -u` and `rg -.etoken` over a folder above it, `jq` and `yq` on a file in it wherever the file stands as a word of its own, and a heredoc fed to `HOME=<dir> bash` whose path climbs out of `<dir>` into it. It no longer refuses `rg -g.env`, which does not search hidden folders.

## 0.145.1

### Patch Changes

- 3f3ed4c: ICM contracts: when a change writes text that tells an agent to run a command or use a tool, the feature research and bugfix reproduce stages now check that it works on each harness that gets the text. The text also says what the agent does where it doesn't.
- d88891d: `werkmeister pr push`, `pr autosquash`, `pr rebase` and `pr thread` refuse a folder that is not a workspace directly in the workspaces root, so a made-up one can't act on another workspace's PR. `pr push`, `pr hold` and `pr thread --ask` no longer write a PR file that is a symlink out of the workspace or a hard link, `pr autosquash` and a rebase that regenerates nothing work in a private temporary folder instead of `.werkmeister/.gate`, and one that regenerates stops when a folder there links elsewhere. `pr thread` now accepts a `<user>/<workspace>-<slug>` branch only once the workspace's first PR has settled, as `pr push` does, and all three refuse it when it carries the name of another workspace on this machine; `pr new` refuses to make such a branch. After a conflict fix, `pr push` no longer commits the PR file on the record branch itself: it prints which file to commit.
- 54633ed: `werkmeister workspace init --config <file>` saves a `standards_override` set in that file (or in the one `WERKMEISTER_WORKSPACE_CONFIG` names) to `workspace.yml`. It was ignored before: the standards table, the standards gate and `skills check` all missed it.
- decf461: SW-1712: a proxy refresh while Docker isn't answering no longer writes a Caddyfile and `features.json` with no workspace routes, which took every workspace's URL down. `feature up`, `feature down`, `feature drop`, `infra up`, `machine clean --all` and `infra proxy-reload` now leave both files as they were, say the routes were not refreshed, and name `werkmeister infra proxy-reload`. `infra proxy-reload` exits 1 when it could not refresh the routes or Caddy rejected the config; it exited 0 before.
- 3c4b22d: PR rules: a code fix made while a PR is open now gets a short review of its own diff, by a fresh subagent, before it is pushed. A rebase with no conflict, or a fix that only rewords text, needs none.
- 0eccfdd: `werkmeister pr watch` no longer wakes a session to address a review when the review bot graphify-labs only posted that its free reviews are used up. Its real reviews still do.
- 593a76c: ICM contracts: every file, stage outputs included, is now written with Write or Edit, never a shell heredoc. An ask or deny rule can match a command that a heredoc's text only quotes, and an unattended run then waits at the prompt.
- dab25e2: ICM contracts: when a `!` command is for the person to run in the same session, the agent gives it, says what it should print and ends the turn with no question box. It checks the result itself once the person replies. The plugin's Stop guard now says to leave a proposed item alone while such a command is pending.
- 4097bf7: SW-1726: a session that is fixing an open PR on hold (`werkmeister pr hold`) counts toward `budget.sessions` until `pr push` or `pr hold --done` lifts the hold. Before, `werkmeister budget status`, `budget fits`, the SDK's `sessionsFull` and `/next-wave`'s launcher left it out, so one session more than the limit could start for each such PR.
- cbd6c84: ICM review step: a finding with a concrete case where the change's own new code does or prints the wrong thing is now fixed as a Should fix, with a test that fails first. It could be rated Nice to have and left in.
- 1a27137: ICM review step: a finding that something which worked before the change now fails, with an older installed CLI included, is now at least a Should fix and counts as a correctness defect.
- c47823c: PR rules: after a push to an open PR, the session waits for the automated review of that commit before it reruns the gate's tests, so a finding no longer wastes a full run. When the PR gets no automated review it runs them right after the push. `pr push`, `pr autosquash`, `pr rebase` and the conflict wake say the same. When a review hasn't arrived after 20 minutes, it runs them anyway.

## 0.145.0

### Minor Changes

- c0d9779: SW-1314: `werkmeister infra connect --dry-run` prints the environment and mounts each shared container would get, with secret values masked, and starts or changes nothing. `internal branch-cli infra connect --dry-run` does the same from a workspace's own build, so a branch's change to `shared-infra.yml` can be checked before it merges. `branch-cli` still refuses a plain `infra connect`. `werkmeister-core/compose_infra` exports `renderSharedInfra`. A `config.yaml` that isn't valid YAML is now reported without quoting its text, which can hold a secret, and with the line and column where the parser gives them.

## 0.144.0

### Minor Changes

- 18ab78d: ICM workspaces get the standards gate: the first edit to a file a standard governs is denied once per session, with that standard's full text in the deny, and the retry goes through. The first deny also carries the universal standards. A repo's opt-outs are respected, and a subagent is gated apart from the main session. Compact and clear reset it. The generated build stages no longer ask to restate a rule beside each edit, and read only the standards for any code edit up front: the gate brings the others. New workspaces have it from `workspace init`, existing ones from the next `feature up`. `.werkmeister/standards.json` is now git-ignored in every workspace. `removeWorkspaceHooks` is gone from `werkmeister-core/hooks_gen`.
- 8400008: SW-1683: close-out records which coding standards each Claude Code session loaded. The metrics event log gets one `standard.load` per session and active standard: loaded before the first edit it governs, after it or never, and how many edits came after a compaction with no new load. The `metrics` report's new `standards` field counts them per standard and per context strategy (`icm`, `jit`). Workspaces closed before this version are not backfilled. The SDK gains `StandardLoadCounts`.

### Patch Changes

- abe7b42: `werkmeister standards check` warns about each relative link in a standard that points at nothing or leaves the repo, naming the file and the target. It does not fail the check. In a JIT workspace, a link such as `../comments/STANDARD.md` now becomes that standard's skill, and any other `../` link gets its real GitHub address.
- 53d9b7d: SW-1675: when `werkmeister feature up`, with or without `--service`, or a queued start fails to start its containers, it now refreshes the proxy routes before it exits. A container of that workspace that you then start by hand is reachable on its URL. If the refresh fails, or Caddy is stopped, a warning names `werkmeister infra proxy-reload`.
- 690003c: `werkmeister standards check`, with or without `--tree`, also validates the shared `.werkmeister/projects.yaml` in the folder it checks. It exits 1 on an email, a `default` or a key that looks like a secret, which would make werkmeister ignore the whole file, so you can catch it before you merge.
- ab6d5a8: The shell edit guard and the `~/.werkmeister` read guard catch rare shell forms that got past them. The edit guard now refuses `xargs -0I {} …`, `xargs cp` with both paths piped in, and `sed -i` on a variable changed later in a loop or through `eval`. The read guard now refuses `/usr/bin/env cat …`, `grep -etoken <file>`, a Grep, `grep -r` or `rg --hidden` over a folder above `~/.werkmeister`, a brace list that steps out of the standards folder, and a read after `pushd` then `popd`. Harmless forms they refused now pass: one `cp` after `pushd "$(mktemp -d)"`, `mktemp -d | xargs -I{} cp -r src {}`, `command -v cp mv rsync`, here-string text for a lone `cat`, `grep`, `rg` or `jq`, a heredoc of plain reads fed to `HOME=/tmp/x bash`, and `rg --color never <pattern>`.

## 0.143.0

### Minor Changes

- e2870f2: `budget.sessions` in `~/.werkmeister/config.yaml` sets the most sessions this machine runs at once in workspaces labelled `focus` (default 4, `0` for no limit). `/next-wave`'s launcher uses it when `--cap` isn't given, `werkmeister budget status` shows `Sessions: 3 of 4`, and `werkmeister budget fits` exits 75 at the limit (`--sessions <n>` checks against another number). ▶ Start work in the Workspaces pane and in VS Code warns when a start goes over it, and still starts. The SDK gains `sessionsFull`.
- 066fb3d: New `werkmeister pr hold [repo] "<what you are fixing>"`: while a session fixes a review comment, its open PR is a draft that says why, out of the merge queue. `werkmeister pr push` marks it ready again, and `werkmeister pr hold --done` does so when there is no such push. Rule 5 and the review wake name it.

### Patch Changes

- f4e9a9d: The self-check of an autonomous ICM stage now names the files under that stage's Inputs. It used to name `BRIEF.md`, which four stages are told not to load.
- c077ed4: `werkmeister pr gate`, `pr open`, `pr new` and `pr watch` fetch a PR file's `base:` into `origin/<base>` only. A value like `+main:refs/heads/x` could write any branch in the clone that every workspace shares.
- ee2ef1a: `werkmeister pr push`, `pr autosquash`, `pr rebase` and `pr thread` read git config only from the source repo, so a workspace that rewrites its worktree's `.git` file, `commondir` or a submodule's config can't run a command on the host. They refuse a repo with `extensions.worktreeConfig` on.
- 9c10faf: The review in an ICM run now lists each new branch of logic with the test that fails when it breaks, or "none". A "none" is a Should fix.
- f2df1f9: Every ICM stage contract now tells the agent to write long command output to a file and read back only the part it needs. Before, only the test steps said so, and only for test logs.
- 1959379: ICM contracts and PR rules: before a run builds host code that reads or runs something in a folder a workspace can write, it lists what the workspace controls there and looks for a way that runs nothing in it. When two review rounds in a row find the same kind of problem in the same code, the run asks the person. The first review of a changed guard, hook or permission rule compares it with the base build.
- b53ff3d: The gate's `revert` row says what it checked: `each of 5 commits reverts with no conflict (not built)`. The contract of a grouped run rules out `git apply --unidiff-zero` for splitting a diff, and says to build each commit alone after a split.
- 45ec8e8: When `werkmeister pr watch` shortens a review or a comment in the message it wakes a session with, the message says so and gives the `gh` command that prints the full comment.
- bae1fda: At each human check of an ICM run, the agent now reads its context use with `werkmeister workspace context`. Past about 60% of the window it commits the record and offers to start the next stage in a new session.
- 2b83164: The gate's follow-ups check skips an `Other option:` line in a decided question, as it does `Alternative:`. The research contract tells agents to write `Alternative:` for an option not chosen.
- 6a3583b: ICM build stages now ask for a fresh review, before the gate, of a review fix that changes a refusal, a permission check or other branching logic. Wording, tests and one-line fixes are exempt.
- 1668ebc: The PR rules now say how to update an open PR's text from its PR file: `gh api -X PATCH`, then read it back. `gh pr edit` stops on GitHub's Projects (classic) error and changes nothing.
- 5a1f8ea: An ICM workspace's `AGENTS.md` now says that every git command that changes something names its repo with `git -C <worktree path>`. The workspace folder and the code worktree are separate repos on a branch of the same name.

## 0.142.1

### Patch Changes

- 32d61dd: On an OpenCode workspace, a message sent when OpenCode lists no sessions starts a new one. The live chat's files stand in for OpenCode's session list only when that list fails.

## 0.142.0

### Minor Changes

- 1e5afea: The dashboard's live chat now follows OpenCode sessions, and a turn that ends in one workspace no longer marks another workspace's card as done when they share OpenCode's background service. Existing OpenCode workspaces get it at their next `werkmeister workspace init` or `werkmeister feature up`.

### Patch Changes

- a3b275f: The Claude Code plugin's session-start install check only reports. It no longer re-links the CLI, installs, builds or edits `~/.claude/settings.json`, and it no longer refuses your first prompt. Drift shows a toast that points to `/werkmeister:install-check`, which now asks before it repairs (SW-1544).

## 0.141.0

### Minor Changes

- 4ef770e: SW-1557: a Jira project in `config.yaml` can name a second one for known issues, `known_issues: KI`, so a problem seen once on each of two machines is recognised as a repeat. `werkmeister issue search` then also searches that project, closed issues included, and `issue create --project KI` files there without a component, rank or group. The post-mortem and triage skills use it in place of new rows in `KNOWN-ISSUES.md`; rows already in that file are still searched and triaged. Without the setting the skills use the file as before.

  An autonomous workspace may file in its own project's known-issues project too, and its `issue create` is now refused when the issue would land on another Jira site than its own project's.

### Patch Changes

- 7e8a4b4: The shell edit guard now refuses a `cp` or `mv` whose destination `xargs` fills in (`ls src/*.ts | xargs -I{} cp x.ts {}`) when it runs in a code worktree.

## 0.140.0

### Minor Changes

- 8a37449: `werkmeister metrics rebuild` now reads your Jira project's bugs and logs each one linked ("relates to" or "is caused by") to a ticket after that ticket shipped. The Metrics tab charts these escaped defects per week and werkmeister version, and the `metrics-trends` tool returns them as `escapedDefects`.
- d2e9392: SW-1454: inviting someone to the GitHub repo is all it takes to give them GitHub push events. `werkmeister machine setup` offers the sign-in, shows one code and restarts the daemon. It finds the broker in the new `repo.github_ingest` setting of a repo's `.werkmeister/services.yaml`, which `werkmeister machine ingest-login` also uses when neither its flags nor config.yaml name one.

  The github-ingest broker now lets in anyone who can read a repo of an owner in the new, required `AllowedOwners` stack parameter. `AllowedUserIds` is removed: the next deploy needs `--parameters AllowedOwners=<org or user>` (docs/github-ingest.md, "Upgrading a stack that used `AllowedUserIds`").

- 3fd8fed: The metrics log now records each pull request's own steps at GitHub's times: ready or draft, reviews, in and out of the merge queue, and when the release batch that shipped it was queued. The `metrics` report and the Flow tab split Working by ICM stage, PR open by step and Awaiting release by batch, each with its own p50 and p90. `werkmeister metrics rebuild` fills in earlier pull requests.
- b297b4e: VS Code: **Review commits** on a workspace card opens a Review list of the branch's own commits, before a PR exists and without pushing (SW-1642). Click a file to open that commit's diff, or step through every file with ‹ and › in the diff's title bar. Checkboxes remember what you reviewed, and one clears by itself when that file's change is different after a fix or a rebase. A workspace with more than one code worktree lists each repo's commits under its own heading. `docs/surfaces/vscode.md` describes it.

### Patch Changes

- 11c230e: `werkmeister pr watch` no longer wakes a session for a pull request comment that starts with `<!-- werkmeister:quiet`, so a CI job can post a report as a comment without it reading as review feedback.
- eee63a2: SW-1598: `werkmeister registry sync` warns when the repo `overrides.standards_dir` names has a `.werkmeister/services.yaml` that it did not read, because the checkout is not directly under your repos folder. Before, its archetypes were missing without a word. The docs now describe that repo, the organization repo: its layout, what belongs in it, and which definition wins for each kind.
- b09f95d: `with-fixture-workspace` takes `--no-wait` anywhere before the werkmeister arguments, not only first, and its `--help` says where a `--services`, `--fragment`, `--fragment-change`, `--change-base` or `--change-branch` file may be.
- 2ae0f23: In a `with-fixture-workspace` run, `werkmeister standards match` refuses a `--tree`, or a `--repo` whose standards folder, that is outside the workspace or holds a symlink, as `standards check --tree` already did.
- 0743a30: A workspace session can no longer read your own `~/.werkmeister` directly. The hook refuses it and names what to use instead: the repo's `.werkmeister/services.yaml`, `werkmeister project list`, `werkmeister machine config`, or asking you. The first stage's contract says the same in one sentence.
- 7202fbf: A failed `werkmeister feature up` points at the log of the container that failed, such as an unhealthy `backend` that `--service frontend` waits on, instead of the requested service's. When a service it starts needs the k8s cluster and the cluster can't be reached, the last line says so and how to fix it.
- ecc1238: next-wave's launcher no longer counts a session toward `--cap` once every PR its workspace needs is open (not a draft) or merged (SW-1651). A finished session that only waits for review used to keep its slot until the merge, so queued workspaces didn't start. A workspace with a draft PR, a PR closed without merging or being replaced, or a PR still to open (an unpublished standards edit, or, while another PR is open, a repo with no PR file) keeps its slot; `werkmeister pr adopt --no-pr` says a repo needs no PR, and the `waiting:` line says how many sessions it leaves out, open and merged. `werkmeister pr adopt` of a GitHub draft, and `werkmeister pr open` on a branch that already has one, now write a `hold:` in the PR file, so that draft keeps its slot too; empty it once the PR is ready.
- a21bbe9: In a `with-fixture-workspace` run the fake docker remembers what `compose up`, `docker stop` and `compose down` did, and the fake Docker Engine shows the same containers, so a gate over the budget starts, stops and skips services as a real one does.
- ba32b37: `internal branch-cli feature up` without `--service` no longer writes the shared Caddyfile, reloads or starts Caddy, or restarts an unhealthy `w9r-k8s-forwards` with the branch's code; it names `werkmeister infra proxy-reload` and `werkmeister infra connect --k8s` instead. `branch-cli` also refuses `infra`, another workspace's feature and any `feature up` or `feature stop` option but `--dev` and `--service`.
- f5de8fc: The shell edit guard now refuses `cp`, `mv` and redirects through a variable (`C=<worktree>; cat > $C/x`) into a code worktree. It no longer refuses `sed -i` on a file outside it that is named through a variable, a write after `pushd` to another folder, or a `git commit -m $'…'` with an escaped apostrophe.
- 01e52ad: `werkmeister machine stats` and `machine optimize` print a recommended memory limit of 1536M or 2560M as it is, instead of as `1G` or `2G`, which could sit just above the observed peak.
- 42d0e39: ICM stage contracts: the pre-approved command step also applies when a stage adds a command, subcommand or action (SW-1658). It now has the spec name the existing allow rule that already matches the new command, or say that none does, after checking `AUTONOMOUS_RULES` and the other pre-approved lists.
- f56501f: ICM feature and refactor contracts: each part of an acceptance criterion is mapped to a named test, not only a test file, and the build stage checks each mapped part against that test's assertions before the review and the gate (SW-1659). A missing assertion used to show only in the PR file, after the full gate had passed.
- 3df0fbd: `werkmeister pr gate --tests` warns before the tests when a branch that is not pushed yet is behind its base, with the number of commits and the rebase to run (SW-1660). `pr open` rebases such a branch, when that applies cleanly, and runs the tests again, so the full gate used to run twice with nothing said. The gate still passes or fails on its rows alone, and a failed fetch doesn't stop it. The ICM gate step now says to bring such a branch up to date first.
- 57e218e: ICM review step: what to do with Must fix, Should fix and Nice to have findings is now a three-line list at the end of the step (SW-1662). "Leave Nice to have findings as they are" sat in the middle of a long paragraph, and three runs fixed them anyway. The list also settles false wording in the change's own docs, comments, help text or release entry: it is reworded even when the review grades it Nice to have.

## 0.139.0

### Minor Changes

- 45120f1: VS Code cards show a merge, failed check, review, conflict or merge-queue change within seconds when GitHub ingest is set up (SW-1031), without ↻ Refresh PRs. Without ingest, or while the daemon is away, the view reads PRs every 2 minutes, says so, and shows the button. The daemon also keeps receiving GitHub events while a `pr watch` pass runs, so a long auto-fix no longer holds back the events behind it.
- 492e60c: New command `werkmeister workspace context` prints how full each session's context window got and when it compacted, before close-out and without writing a file; `--json` prints JSON. The `postmortem` skill reads it and proposes a problem row for each session that compacted or passed 80% of its window (SW-1090).
- 90a25ac: The `/workspaces` pane and the band above the prompt no longer each sweep Docker and every workspace on their own (SW-1305). Their timers ask the daemon, which answers all of them from one sweep up to 4 s old (25 s for CPU and memory); a press still gets a fresh one. After 5 minutes with no prompt, turn or press a session's band refreshes once a minute and its pane every 30 s, until the next one. With the daemon or Docker down they read by themselves, as before. The `status` and `resources` tools take an optional `maxAgeMs`, and a `status` that can't reach Docker now carries the code `DOCKER_UNREACHABLE`, so VS Code can say so.
- d227f08: A PR in GitHub's merge queue reads `Queued` instead of `Open` on the workspace cards (dashboard, pane, VS Code), with its place in the phase line: `PR open · queued (#2)` (SW-1507). It no longer asks you to merge it. `werkmeister pr status` prints `open, queued (#2)`, the `workspace-prs` tool `[QUEUED #2]`, and `workspace-prs` and `check-in` carry `queuePosition`. Out of the queue it reads `Open` again.
- 4a1582a: `werkmeister standards check` now warns when the configured standards folder's git checkout has uncommitted changes, or commits that are not on origin, since changes to the standards go by PR (SW-1515). The check still passes, compares with what was last fetched, and fetches nothing. `checkStandards()` returns the same messages in `warnings`.
- 66d4116: Changes to the standards now go by PR (SW-1516). `werkmeister standards edit` opens a worktree of the standards repo inside the workspace and prints the folder to edit; `werkmeister standards pr --title "<title>"` commits it, opens the PR and removes the worktree. `werkmeister notes graduate`, the graduation prompt in `werkmeister feature down` and the `notes` MCP tool open a draft PR instead of writing into the standards checkout, and the PR becomes ready once its `TODO(graduate)` placeholders are filled in. The note counts as graduated once that PR is merged. A standards folder with no git `origin` is still written in place. An autonomous workspace pre-approves only `standards check` and `standards match`, so `edit` and `pr` ask; there, `--tree` and `--repo` must name a folder inside the workspace. Closing out or removing a workspace refuses while its standards edit is not published. The SDK gains `graduateNoteByPr`; `graduateNote` is unchanged.
- 6d7e0a7: SW-1597: a team can share its projects in one file, `.werkmeister/projects.yaml` in the repo `overrides.standards_dir` points at: tracker, site, key, org, repos, board, `issue_statuses` and `group_cap`. Your own `config.yaml` then needs only your email, and any field you set there wins. `werkmeister project add` offers the shared projects and asks only for what is missing. The shared file is refused, with the key named, when it holds an email, `default` or a secret-looking key. With no `projects.yaml`, nothing changes.
- 1a39666: VS Code cards change within 2 seconds of a container, stage, prompt or permission change (SW-1612). The daemon pushes each change over a new event stream, `GET /api/events/stream`, instead of the extension asking every 5 seconds. While the stream is down, for example during a daemon restart, the view checks every 15 seconds and says so.
- ab9fc88: SW-1631 The built-in archetypes ask for more coding standards: `security`, `typescript` and `migrations` on `node-service`; `security`, `typescript` and `cli` on `node-tool`; `security` and `typescript` on `mcp-client`; `typescript` on `node-web` and `react-19`. To get them, update your standards checkout and run `werkmeister registry sync`; an existing workspace changes at its next `werkmeister workspace init`. A repo opts out by name with `standards_remove` in its fragment. When your standards tree lacks a standard that werkmeister's own defaults name, `werkmeister standards check` now warns instead of failing. A name in `standards_remove` still fails the check on a machine whose tree lacks that standard.
- fecca86: VS Code: with seven or more workspaces the Workspaces view draws each one as a single line, its name and status, over its progress bar (SW-865). A card that needs you and the one your terminal is in stay whole; click a line to open it, and the up arrow before its name to close it.

### Patch Changes

- 961c5ac: The bugfix workflow's `repro.md` now carries an `## Acceptance evidence` list: for each acceptance criterion, the test kind, command and file it asks for. The fix stage, which doesn't read `BRIEF.md`, produces each item, and the exercise stage reads the list (SW-1243).
- 313423b: The bugfix workflow's reproduce stage now names the repo's own `.werkmeister/services.yaml`, its `validate:` text included, among the places to search for text that restates the changed rule (SW-1413).
- 54dd6a2: The bugfix workflow's reproduce stage now has a fix that unsets, drops or overrides an env var or flag list every place that reads it and what each one guards, and say how the change reaches each guard before the fix is decided (SW-1414).
- cd4e945: Every generated stage contract now says that `git -c …` is denied (in an interactive workspace it asks) and that plain `git -C <worktree> …` is the way to run git (SW-1567).
- 07d057c: `/mcp` shows werkmeister once (SW-1568). The `workspaces_pane_fill_create_form` tool is now listed by the werkmeister MCP server and still answered by the plugin's `/workspaces` pane; the plugin no longer registers it as a second server. Update the CLI and the plugin together: with an older CLI the tool is missing until it updates.
- a8b1afe: The bugfix workflow's reproduce stage now says to run the command an issue names and record its failure, with a unit test in addition to it, never instead of it (SW-1583). When the command can't run, `repro.md` says why.
- 3547292: The icm stage contracts now say a hand-off question must repeat the exact, complete command and say where to run it: which machine and which terminal (SW-1621). The question may no longer shorten the command or point to the reply, which the question dialog can cover. The reply still carries the command on its own line, for copying.
- c8574a6: An interactive workspace now tells the agent to ask anything it needs from the person through the harness's question tool, in the turn it finds out it needs it (SW-1624). The stage contracts tied the tool to the stage's check, a hand-off and an open review finding, so a decision found mid-stage could sit in a status update. An icm workspace says it in every human check, a jit workspace in a new `## Asking the person` section of `AGENTS.md`. Nothing changes for an autonomous run, which records its decisions, or for a harness with no question tool. An existing workspace gets the text when `werkmeister workspace init` next regenerates its files.
- eaecbb4: `with-fixture-workspace` runs against an organization repo (SW-1629). A `--config` file may set `overrides.standards_dir` to a folder under the worktree or the workspace, which is copied into the fixture, or to a path inside the fixture such as `'{{repos_root}}/app'`, so organization skills, work types and standards run in a fixture. Every other `overrides` key is still refused. `--workspace` and `--workspace-field` also take `standards_override`.

  Two paths are now checked everywhere, not only in a fixture: a standard whose `domain:` holds anything but letters, digits, `_`, `.` and `-` is skipped, since init could write its skill outside the workspace, and `werkmeister notes graduate --slug` refuses the same, since it could write outside the standards folder.

- 8df0d56: The feature workflow's spec stage now runs every code sample in user-facing text before the spec is approved, once with every optional value given and once with each left out, and names the command and its result in `spec.md` (SW-1634).
- 045f165: `with-fixture-workspace` refuses to read the workspace token in a code worktree too (SW-1635). With `harness: cursor`, `workspace init` writes the token to each worktree's `.cursor/mcp.json`, and a file option took that file when it was named by its path in the workspace, so a run could print the token. The refusal now reads one list in core, `WORKSPACE_TOKEN_FILES`, that the code writing those files uses, and a test fails when init writes the token to a file missing from it.
- 627e02f: The icm stage contracts now ask for a trial of a host script after its review, before a person gets it (SW-1647). Once the review's Must fix findings are fixed, the agent runs the script in the container with a temporary HOME, from a copy of the files it needs with no `node_modules`, as on a host worktree, and reads what it wrote. A step that can't run there, such as a browser or a login, is named in the hand-off. The review now also lists the absolute paths, Docker calls and host processes the script reaches.
- ef4e4f2: When a change rewords text a program prints or a value it exports, the stage contracts now say to search the tests for the old text and for readers of that value before the gate run (SW-1650). The rule it sharpens was only in the bugfix workflow's fix stage; the feature and refactor implement stages and the w9r-extension build stage now carry it too.
- abe5b94: When the Claude Code plugin and the CLI are on different versions and the plugin needs something the CLI lacks, the workspaces pane now says so and names both updates to run, instead of showing `core.<name> is not a function` (SW-758). A plugin installed before this release still shows the old error until it is updated.
- 1044f94: The feature workflow's research stage now checks a recommended timeout, poll interval or wait cap against every bound it races, and writes the worst-case sum beside the recommendation in `decisions.md` (SW-967).

## 0.138.0

### Minor Changes

- c665b92: SW-1626: `pr gate --detach` and `pr open --detach` wait for room in the budget up to 4 hours in all, not 30 minutes. Beside containers a person had up, a start still waits 30 minutes. A detached run that gives up says so, naming the rows it did not test, in its log and to the workspace's open session. Any gate that ends `retry later` now keeps the lint and test rows that passed, in `.werkmeister/logs/gate-rows-<worktree>.json`: the next run on the same files, base and commands starts with the others. Without `--tests` it still tests the workspace's api and web services, whose baseline rows need them up. In the SDK, `defaultDeps({ detached: true })` waits as long.

### Patch Changes

- 2cb5ca5: The `werkmeister` command finds a Homebrew or installer node (`/opt/homebrew/bin/node`, `/usr/local/bin/node`) when PATH and nvm have none, so VS Code's card buttons work in a VS Code started from the Dock.
- 37cde60: `werkmeister budget status` no longer says "docker unavailable" while Docker works, and a start no longer skips its budget check then (SW-1617). Two causes. The read asked the docker CLI for `NanoCpus`, a name it doesn't know (its own is `NanoCPUs`), so it fell back to the engine's raw reply, and on an engine that leaves out `MemoryReservation` (kiri) every read failed while a feature ran. And a container removed between `docker ps` and `docker inspect` threw away the features still running. Any other failed read still counts as unreadable. On such an engine the budget check, preemption and the idle reaper now see what runs, so a start can wait for room and an idle feature is stopped.
- 2dfb994: SW-1620: `feature up` no longer refuses a workspace over a missing `WERKMEISTER_MCP_TOKEN` that the machine already holds. A service that lists it under `secrets:` now gets the token from `~/.werkmeister/mcp-token` when neither the workspace's `env_vars:` nor `secrets.env` sets it, so nobody copies it by hand. With no token anywhere, the message names the command that creates it, `werkmeister infra connect`. The token is also redacted from werkmeister's logs.
- 5a8b0b9: next-wave's launcher no longer counts a merged workspace's session toward `--cap` (SW-1623). That session stays open until the release, and the release waits for the whole wave, so once merged sessions filled every slot nothing queued could start. `start-rest.sh` now leaves out a workspace whose PRs have all merged, or that was abandoned or closed out, on each poll, and its `waiting:` line says how many: `waiting: 4 wave sessions running (cap 4, 2 merged not counted)`. `werkmeister internal session-live` prints a second line, `wave-ended <state>`, for such a workspace; its exit codes are unchanged. Core exports `waveEnded`.
- a7205ef: SW-1633: a PR file's `base:` that starts with `-` can no longer reach `git fetch` as an option. `base: "--upload-pack=<program>"` made `pr gate`, `pr new` and `pr watch` run that program. The base row now fails and nothing runs.
- a932306: SW-1640: `pr gate` and `pr open` finish when the services they start don't fit the budget together. The gate runs what fits, then stops the containers it started and starts the next service, so each row gets its turn. Before, it waited 30 minutes for room its own containers held and ended `retry later`, the same way every time. A service that can't fit beside containers that were already up fails at once, with what it needs, what the feature holds, the budget and the ways out; `feature up --service` says the same.
- 8afafb9: SW-1643: routed `https://` hosts now use the certificate `machine setup` made and your machine trusts, so browsers and `curl` open them without a certificate error. Before, the proxy always used its own untrusted certificate. A host the setup certificate doesn't cover, or a certificate that is missing, broken or expired, still gets the proxy's own. To pick it up, run `werkmeister infra proxy-reload` once; if you set `ingress.certs_dir` to your own folder, run `werkmeister infra up` first, so the proxy sees that folder. On Linux setup doesn't trust the certificate for you: add `~/.docker/certs/localhost.crt` to your trust store. A proxy reload also checks that Caddy can load the new config first, and keeps the running one if it can't.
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

- 6731112: Esc goes back one question in the terminal wizards: `machine setup`, `workspace new`, `project add` and `machine config --write`. Your earlier answer is offered again. Keep it and the later answers stay as defaults; change it and the questions after it start fresh. Esc stops at a step that already took effect, such as a project you added. Ctrl-C still aborts, and piped input works as before.
- 88c6433: A repo can let agents inspect its running React app. List the new built-in MCP server `chrome-devtools-react` in an archetype of the repo's own, and load `react-devtools-cdt-mcp` in the app in development only. It drives a temporary window of the browser set in `overrides.browser`. No built-in archetype turns it on, so existing workspaces don't change. Steps: `docs/registry-fragments.md`, "React DevTools for agents".
- 73911f3: The clone that holds workspace records is now named after its repo: `machine setup` clones `overrides.workspace_repo` to `<repos_root>/<its name>`, for example `werkmeister-workspace`. An existing `sandbox-workspace` clone stays in use where it is, so nothing to do on a machine that has one. If a folder of the new name is a clone of another repo, werkmeister says so and leaves it alone. How to move an old clone: `docs/configuration.md`, "overrides.workspace_repo". With no repo configured, the default is now `<you>/werkmeister-workspace`. In the SDK, `WORKSPACE_ROOT_REPO` is gone; `recordCheckout` gives the clone's path.
- 9674f80: `werkmeister issue create` now places the ticket it files on Jira: it sets the component, ranks it on the project's board and adds it to a matching open group, or says why not. New flags: `--component`, `--blocks`, `--blocked-by` and `--no-group`. A body that says "Depends on KEY" is refused before filing unless `--blocked-by KEY` is passed. `/next-wave` checks the tickets created since the last triage and asks once about any that still need a place. In the SDK, `linkIssue` takes a link kind, `updateIssue` takes a `component`, and the Jira tracker gains `listOpen` and `rankIssue`.

### Patch Changes

- c8dc1cb: Shorter sentences in `--help` and the man pages for `feature up`, `pr`, `issue`, `budget`, `metrics rebuild` and others. What the commands do is unchanged.

## 0.136.0

### Minor Changes

- 44b5110: An archetype's `skills:` can name your organization's own skills, not only the ones that ship with werkmeister. Put each in `.werkmeister/skills/<name>/` in the repo that `overrides.standards_dir` points at, and `werkmeister workspace init` copies it into the workspaces whose services use that archetype. A name that also ships with werkmeister is an error that names both folders, and neither is copied. Init now removes a skill it copied once no archetype of the workspace lists it, even when its source is gone, and prints a `skills:` name it can't find as an error instead of a warning (SW-1596).
- 0e46229: SW-937: a repo chooses its coding standards in its `.werkmeister/services.yaml`. `repo.standards` replaces the default (`universal:`) set, with `[]` for none, and `repo.standards_remove` drops a standard by name, whether the default set, an archetype or the repo itself brings it in. `werkmeister standards check` reports a name in either key that no standard has, and `werkmeister machine detect` proposes the default set in a new fragment, marked as a guess.

  Nothing changes until you edit your fragment. After a change merges, run `werkmeister registry sync`; then run `werkmeister workspace init` in an existing workspace to update its standards table. See "Choosing standards" in `docs/registry-fragments.md`.

  Two fixes apply at once. `standards_override.remove` in `workspace.yml` now removes a `universal:` standard too, which it used to ignore. And after a compaction, a JIT workspace is reminded only of the standards active in it.

### Patch Changes

- 156aeeb: SW-1013: `with-fixture-workspace --jira --issue SW-595` takes a Jira key, resolved on the fixture's fake Jira.
- c3660f1: SW-1216: `with-fixture-workspace` takes `--then-anyway <args>`, a step that runs even after an earlier one failed. A run that uses it prints each step's exit code and exits with the last one's. `with-fixture-workspace --help` lists every fixture option.
- 08a1508: SW-1241: every `with-fixture-workspace` file option takes a file anywhere in the workspace, such as `.werkmeister/fixture/` or a stage's `output/`, except an `.env*`, a `.git` and the workspace token.
- 8f213aa: SW-1254: `with-fixture-workspace --platform darwin [--mac-load <n>]` runs the fixture's CLI as macOS at that load, so a Mac-only path such as `budget.host_load_mac` can be exercised on Linux.
- 0e92327: SW-1391: `with-fixture-workspace --dirty <path>` leaves an uncommitted change in the fixture's code worktree, so the gate can be run on a dirty one.
- 1a851ca: SW-1420: `werkmeister pr watch` and `werkmeister pr status` now say when CI never started on a PR's head. GitHub can drop a push's event, and the PR then sits blocked with an empty check list. Once GitHub has no workflow run, check or status 5 minutes after the push, `pr watch` wakes the session with `CI never started on <head>` and the commands that push a new one (`pr rebase`, or an amend when main hasn't moved, then `pr push`), and `pr status` prints the same. If the new head gets no CI either, the session is told once to ask the person, not to push again. A PR that conflicts, or a repo with no workflow that runs on every PR to the base (a path filter counts as not every PR), gets no message.
- 5b2b0b9: SW-1445: `werkmeister standards check --tree <dir>` checks another standards tree in place of the configured one, such as a branch before it merges.
- abdf725: SW-1476: `with-fixture-workspace --config` takes `ingress.local_domain` and `ingress.remote_domain`, so generated hostnames can be checked under a machine's own domains.
- d4fb9e7: SW-1525: `with-fixture-workspace --config` takes `projects:`, so project mapping and defaults can be checked in the fixture; a Jira project there can only point at the fake Jira.
- 7560edb: Grok started in a code worktree of a `harness: cursor` workspace now loads werkmeister's hooks and MCP server, and a rule that points it to the workspace's `AGENTS.md` (SW-1537). `werkmeister workspace init` and `werkmeister feature up` write them into each worktree, ignored by git; a file the repo tracks itself is left alone with a warning. Run `grok --trust` once in each worktree. The worktree's `.cursor/mcp.json` holds a copy of the workspace token, which a container that mounts the worktree can read.

  The standards gate also works now when a session's folder is a repo with its own `.werkmeister/`, on every harness that runs it. Before, it found no standards there and let every edit through.

- 79d504e: On a `harness: cursor` workspace, `claude-transcript`, the session list, usage and the dashboard's live tail now read Grok sessions, and `claude-resume` can open one by id (SW-1538). It reads what Grok 2.x writes under `~/.grok/agent-host/`; sessions from Grok 1.x are not shown. Grok records no cost, so the dollar figure is an estimate from built-in `grok-4.7` rates, which a row in `~/.werkmeister/model-pricing.yaml` overrides. `claude-send` still can't send to Grok, so `werkmeister pr watch` reports that it could not resume the session when a PR needs work.
- cd9f261: SW-747: `with-fixture-workspace --services-from <fragment> <svc>[,<svc>]` builds the fixture's registry from the current rows of a repo's `.werkmeister/services.yaml`, so they are no longer copied by hand.
- a9f24ea: SW-859: `with-fixture-workspace --then-stop <feature>` takes a `--running` feature away between steps, so one command can show a queued feature starting once its holder stops.
- 8008412: SW-884: `with-fixture-workspace --issue-body`, `--issue-title` and `--issue-comments` give the fake gh's issue its text, and `--print` reads the workspace a `workspace new` step made, so create-from-issue can be checked end to end.

## 0.135.0

### Minor Changes

- b3f696d: ICM work types also load from the organization repo, `<standards_dir>/.werkmeister/workflows/<type>/`, where `<standards_dir>` is the checkout `overrides.standards_dir` names (SW-1595). A type several repos share now lives in one place. A workspace repo's type and one in `~/.werkmeister/workflows/` still win over it, and it wins over the built-in; init names the folders it shadows. The create form lists these types, and they may ask only for the grants a repo's type may.

### Patch Changes

- 1a0d79b: When Docker stops answering, werkmeister says so. A `werkmeister pr gate` row that Docker cut off, or a start that failed while Docker was down, names Docker and its error, and the gate exits 75 (rerun) instead of failing. `werkmeister feature up` adds Docker as the cause, and what to do next, to "docker compose failed (exit N)".
- d4a25c1: `werkmeister pr gate`: when a service's container can't start, for example because a secret is missing, its test and baseline rows give that reason. They no longer say "waiting on capacity" because another service's container stopped.
- f9c18a4: `werkmeister pr autosquash` and the rebase `werkmeister pr open` does on a branch behind its base no longer erase an edit you make while they run (SW-1586). Both rebased in your worktree and ran `git rebase --abort` when the rebase stopped, which reset the edit away. They now rebase in a copy, as `pr rebase` does, and move the branch only if the worktree has not changed. If it has, they say so and leave the branch as it was.
- ec38af8: `werkmeister pr open`'s closing `pr watch:` line now says what will wake a terminal session: the 10-minute schedule, pushed GitHub events, both or neither (SW-1593). It looked at the schedule only, so on a machine that receives events it said nothing would wake the session. The daemon's `/api/status`, and `daemonStatus` in the SDK, report the events side as `receivingEvents`: true while its last poll of the queue succeeded.
- 7bb11a1: SW-1601: in a new `bugfix` or `incident` workspace, the stage contracts run the full `werkmeister pr gate --tests` once, in `03_exercise` after the last review round, instead of in `02_fix` before the review. `exercise.md` now records its result.
- 2682ac6: SW-1603: a session that ends no longer stops its workspace's containers while a PR gate runs there (`werkmeister pr gate`, or the gate in `pr open`), as a detached one does: the auto-stop took them down mid-row. Every stop werkmeister makes now leaves a record that names what asked for it, and the gate prints it for a row the stop broke: `feature stop`, Stop on a card, the `stop` tool, the session's auto-stop, `pr open`, a merged PR, `feature down`, removing a service or a worktree, `machine clean --all`, and a gate stopping what it started. Restart the host daemon after upgrading: an older one doesn't name the auto-stop.
- 4b831ff: SW-1607: the feature pipeline's `02_spec` contract asks when stored state is cleared and what happens to it later, as the bug pipeline's `01_reproduce` does. Both now also cover a label or field written to an outside system, and an item that changes after the write.

## 0.134.1

### Patch Changes

- a18e264: A question that was still open when a workspace's Claude session ended is asked again when the session resumes (SW-1582). Claude Code marks such an `AskUserQuestion` call as interrupted and starts no turn, so the run waited until the person typed. The werkmeister plugin now prompts the session once, within about 15 seconds of the resume. A question that was answered or dismissed is not asked again.

## 0.134.0

### Minor Changes

- d319931: One wave can run on several machines. Set `next_wave: { machine: <name> }` in `~/.werkmeister/config.yaml`, and `werkmeister issue ready` and `/next-wave` leave out work labelled `wave-<other machine>`. `/triage` proposes a machine per group from `next_wave.machines` and writes the labels after you approve. `werkmeister machine config --check` validates the setting. With no setting, nothing is left out. This replaces a hand-written "Two-machine waves" section in the root `CLAUDE.md`.

  On Jira, `issue ready` now reads every ready issue instead of the first 100, and `listReady` returns each issue's `labels`.

### Patch Changes

- a59ba66: SW-1581: `werkmeister pr gate` and `pr open` say a test row was killed, probably out of memory, and exit 1 when its first run ends with exit 137 and its automatic retry fails because the container went down with no stop werkmeister recorded. They read `retry later (no capacity)` and exited 75, so people reran a row that needed more memory. Werkmeister now records a `feature stop`, a `feature restart` and the session's auto-stop, as it did its own stops, so a row one of those killed still asks for a rerun. The auto-stop goes through the host daemon, so restart the daemon after upgrading: an older one records nothing. A container stopped outside werkmeister (`docker stop`) after such a kill also reads as killed.
- 9dd4dd7: SW-1584: the generated bugfix `01_reproduce` contract asks, when the fix adds persisted state, what the state is keyed to. The agent walks the state through three sequences before it proposes the decision, and gives each one that applies a test: a second item while the first holder still runs, a second holder after the first has expired, and an item that never clears.
- 080b8e0: SW-1585: the generated stage contracts have the agent ask for checks only a person can run once, after the last review round's fixes are in and the agent's own checks pass. It asks earlier only when the result decides the design, and says so in the question. When a fix follows an answer, it asks again only for the checks that fix reaches.
- e73d960: When the host isn't macOS, the dashboard now shows the command that attaches to the tmux session a button opened, with a Copy button: Continue in Terminal and New session on a workspace card, Continue in Terminal in the chat panel, and Reconcile with issue on a PR card. Before, nothing said how to reach that session. When the chat panel can't open a session it now gives the reason, on every system; before, it always asked whether the session was reachable (SW-1587).
- 55ed6d5: SW-1590: `werkmeister pr gate` and `pr open` try a service's baseline check once more when it times out, and its row says `retried once after timeout`. One slow answer from a page, on a busy host or after an idle spell, failed the whole gate. A check that times out twice still fails, and any other failure is not retried.

## 0.133.0

### Minor Changes

- 9abccd6: A machine carries only the services and k8s forwards of the repos it develops. `werkmeister machine setup` lists the checked-out repos, all on by default, and leaves the ones you untick out of the registry (`disabled_fragments` in `~/.werkmeister/services.local.yaml`). When no repo that is on declares a k8s forward, `werkmeister infra up` and `infra connect` no longer start the `k8s-forwards` container, and remove one left from before. `werkmeister workspace new` for a repo that is off stops before creating anything and says how to turn it on. Generated `infrastructure:` entries now name their `repo:`.

## 0.132.5

### Patch Changes

- ef71a0f: SW-1280: `with-fixture-workspace` takes `--workspace-field <key>=<value>` (repeatable), which sets one field of the fixture's workspace.yml, such as `issue_id=SW-595` or `autonomous=true`, without a file. It takes the same keys as `--workspace <file>` and wins over that file. `--workspace`, `--config` and `--running` now also accept a file under the workspace's own `stages/`, so evidence files no longer have to be copied into a code worktree. `issue start` in a fixture run no longer asks the real GitHub or npm whether the CLI is current.
- 6b269e2: `werkmeister pr rebase` (and `pr rebase --autosquash`) now rebases in a temporary copy of the code worktree. An edit you make in the worktree meanwhile is no longer amended into a commit while `regenerate:` runs, or erased when the rebase stops: the command fails, keeps your edit or commit, leaves the branch where it was and says to commit and rerun. A new file that `regenerate:` makes, which no commit takes, is now named in the output instead of being left in the worktree.
- 2cc0bc7: Taking a repo out of `repos:` and rerunning `werkmeister workspace init` now removes its worktree on a Linux host when its containers wrote files there as root (node_modules, dist, .turbo). Init stops this workspace's running containers that mount the worktree, a throwaway container gives the files back to you, and then the worktree goes. If that fails, nothing is deleted: the error says why (with the `sudo chown` command to run when files are left), and rerunning init finishes. The rollback of a failed create does the same, and now says when it can't remove a worktree.
- 98056dd: On Linux, `/next-wave`, `claude-resume`, `pr-reconcile` and the pane's Logs button open their session in a detached tmux session and say how to attach to it; before, they called macOS's `open` or `osascript` and failed. Without tmux they say to install it. `resumeClaudeInTerminal`, `launchPrReconcile` and `followLogsInTerminal` return that command as `attach`. On every system, `/next-wave` now reports a session still waiting at Claude Code's trust prompt as `needs a person`, not `started` (SW-1580).

## 0.132.4

### Patch Changes

- 31b6b60: SW-1529: A `werkmeister feature up --service` or `werkmeister pr gate` / `pr open` start that waits for capacity now says when the wait begins who holds the budget, what the start needs against what is free, and whether the Mac's load is the cause, beside the longest wait. `feature up --service` waits up to 20 minutes instead of 10 before it exits 75 and stays queued.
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
- 301e466: The Claude Code plugin's session-start install check runs only when a session starts in the workspaces root (`paths.workspaces_root`). In any other folder it no longer repairs the CLI or refuses the first typed prompt (SW-1543).
- a1c6087: `werkmeister issue start` no longer exits 1 with an ENOENT on `node_modules/package.json` when werkmeister was installed from npm: its `CLI:` line now compares the installed version with the latest release.
- 2d57c01: SW-1550: the `werkmeister pr gate` follow-ups check also skips an options list headed `Other options:`, so a follow-up offered only in an unchosen option there no longer fails the gate.
- e455a04: From a repo checkout, `werkmeister machine setup` and `werkmeister workspace init` warn again when the installed Claude Code plugin is stale or missing: they looked for the checkout's plugin in a folder that does not exist. A plugin loaded through `CLAUDE_CODE_PLUGIN_DIRS` is not reported as missing (SW-1551).
- 974ed87: SW-1552: when `werkmeister pr gate` or `pr open` is stopped or killed, the test run it started in the container ends too, and `werkmeister budget status` no longer shows it as a run in flight.
- 977ca09: SW-1553: `werkmeister pr gate` skips, by name, a service it can't start for a missing secret when the workspace doesn't run it and no changed file maps to it (a root `turbo.json` change reaches every service). Any other failed start still fails the gate.
- aaa33b2: `werkmeister pr open` now runs a service's `regenerate:` in a temporary copy of the code worktree. An edit you make in the worktree while it runs is no longer committed and pushed, or erased when the command fails: `pr open` stops, keeps your edit, undoes its rebase and says the worktree changed, so a rerun regenerates again. A commit you make meanwhile also stays. After a commit, or an edit to a file the base changed too, the rebase stays as well, and the message says to regenerate by hand.
- 6d64525: `werkmeister workspace close` and `workspace abandon` no longer stop halfway with an EACCES on a Linux host. Files the workspace's containers wrote as root (node_modules, dist, .turbo) are given back to you, by a throwaway container that sees only the workspace folder, before anything is deleted. If that fails, nothing is deleted: the error names the `sudo chown` command to run, and closing again finishes.
- 5d9e845: SW-1563: `werkmeister pr gate --detach` and `werkmeister pr open --detach` run outside the Claude Code session that starts them, so the run survives Claude Code stopping background jobs under low memory. The command follows the run's log and returns its exit code; the same command given again follows a run still going. The generated PR rules now use `--detach`.
- 024a9a5: SW-1526: the `werkmeister` wrapper run under `node --test` inside a fixture (`WERKMEISTER_FIXTURE`) pins its own root, so a test that spawns it no longer fails with `sandboxRoot() reached in a test without pinWerkmeisterRoot()`.

## 0.132.0

### Minor Changes

- bb9bbf4: GitHub push events now reach every machine you sign in on. Each machine gets its own queue and its own copy of each event, where before two machines signed in as the same GitHub user competed for one queue. The daemon makes the machine's id (`GITHUB_INGEST_MACHINE_ID` in secrets.env) by itself, so a machine that is already signed in needs no new sign-in: redeploy the github-ingest stack, update werkmeister on each machine and run `werkmeister daemon restart`. A machine that stops connecting gets no new events after 24 hours, and its queue is deleted after 15 days by the next session of another of your machines.

## 0.131.2

### Patch Changes

- c37173b: `werkmeister pr rebase` that stops on a conflict now prints the git steps that finish the rebase by hand, as do `pr open`'s base row and `pr watch`'s conflict message. When the base is `main`, each git step matches a workspace allow rule, and none opens an editor, changes a commit's author or message, or moves another branch. Every workspace gets the exact rule `git commit -C REBASE_HEAD`; an interactive one also gets `git add` and the exact `git rebase --no-update-refs origin/main`, `git rebase --continue` and `git rebase --abort` in its own worktrees (`git -C <worktree>`). Interactive workspaces now also deny git's `--output` and `--no-index`, as autonomous ones do: `git diff --output` could write a file that a later allowed git command runs. A git command that only mentions one of them, such as in a commit message, is refused too. An existing workspace gets these rules at its next `werkmeister workspace init`. A failed `regenerate:` and a conflict under `--autosquash` now say what to fix instead of printing a rebase that does not help.

## 0.131.1

### Patch Changes

- 339f939: The browser dashboard takes `?theme=light` or `?theme=dark` on its URL to force that palette, whatever the browser prefers (SW-1253). The MCP App views (Claude Desktop) now take their colours from the host app's theme too, not the OS preference.
- 02631e7: A workspace card keeps its ICM stage bar, every segment done, once all stages are finished, including under "Ready to open PR", "Awaiting release" and "Ready to close out" (SW-1271).
- 4653bfd: After its own rebase, `werkmeister pr open` runs the repo's registry `regenerate:` when both sides changed a `linguist-generated` file, instead of failing the base row. With no diff it goes on to the tests; a diff is amended into the commit that last touched the file. It still stops and names the file for a lockfile, in a repo with no `regenerate:`, or when the command fails. `werkmeister pr gate` passes the base row in the cases `pr open` handles (SW-1279).
- b5a86ee: Inside a workspace, the Bash hook now refuses `sed -i`, `perl -pi` and shell redirects or heredocs into a code worktree, and points at the Edit and Write tools. It also refuses `git checkout -- <path>` and `git restore <path>` when the path has unstaged changes, and suggests a WIP commit. Existing workspaces get it with the upgrade, with no `workspace init` (SW-1357).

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

## 0.129.0

### Minor Changes

- f3b0650: New workspaces keep each repo's worktree in `code/<repo>`, ignored by one `/code/` rule, and get a `<workspace>.code-workspace` file that opens every repo in VS Code, Cursor or Windsurf. Workspaces created earlier keep their repos at the root; they get the `.code-workspace` file too on their next `workspace init`.

## 0.128.1

### Patch Changes

- 5ea6e69: `with-fixture-workspace --tty` passes a terminal's stdin to each step (it refuses a stdin that is not a terminal), and `--gh-files <path>[,<path>]...` sets the fake gh's PR `files`, so the fixture reaches SW-891's person path and SW-892's registry sync on merge (SW-959).

## 0.128.0

### Minor Changes

- 2b07a1d: SW-924: `werkmeister project add` (and `machine setup`'s add step) lists a Jira project's boards and the picked board's columns, so `board.id` and `board.ready` are picked from Jira, not looked up by hand. After the write, `project add` prints what `machine config --check` reports. A site the `JIRA_BASE_URL`/`JIRA_EMAIL`/`JIRA_API_TOKEN` variables point at no longer asks for a token.
- f9b4651: A project in config.yaml takes a `repos:` list of checkouts. A workspace created for those repos with no issue ref or `--project` now records that project instead of leaving it to the default; repos mapped to different projects fail the create, naming each repo's project. The wizard and the /workspaces pane's Create tab ask for the project after the repos and fill it in from the mapping (SW-925).

## 0.127.3

### Patch Changes

- 226ad3a: `with-fixture-workspace --gh-mergeable <MERGEABLE|CONFLICTING|UNKNOWN>` and `--gh-head <sha|origin>` (in-process `ghMergeable`, `ghHead`) set what the fake gh's `pr view` reports; `origin` is the PR branch's head in the fixture's bare origin at each view. `--session` (`session`) gives the fixture workspace a Claude Code session under its temp HOME, so `pr open` records it and `pr watch` checks the PR, waking the session only through the failing claude stub. Together, `--worktrees --gate --session --gh-mergeable CONFLICTING --gh-head origin workspace init --no-build --then pr open --then pr watch --then pr push` runs `pr watch`'s conflict wake and `pr push`'s lease end to end. A bad `--gh-mergeable` or `--gh-head` value exits 2 (SW-922).

## 0.127.2

## 0.127.1

### Patch Changes

- 7e1bb14: SW-1477: `werkmeister feature up` rewrites `.werkmeister/werkmeister-context.md` when it no longer matches what it would generate now, so after `ingress.local_domain` (or the registry) changes the file names the hosts `feature up` serves, without `werkmeister workspace init`. An unchanged file is left alone.

## 0.127.0

### Minor Changes

- 7e024f9: SW-1222: `werkmeister standards match` prints the configured standards and which `applies_to` globs each given file matches, as JSON. The plugin's new `standards-coverage` skill uses it with Graphify to report code that no standard's globs cover.

### Patch Changes

- fe5f217: SW-1488: a feature whose session waits on a person no longer holds its room against a gate's or `feature up --service`'s start until a person frees it. It no longer reads as a run in flight for 30 minutes after its gate ends: only a live gate (its `last-exec` beat in the last 2 minutes) or a pause keeps it, and a `docker exec` running in it keeps it until its question is 5 minutes old (`STARVE_MS`); then the start preempts it as an idle one. A start now fails `NO_CAPACITY` at once ("only a person can free the room") only when the holders that could make room are paused. `Lease` gains `paused`.
- e8611f8: SW-1490: a workspace in an interactive run keeps its containers between stage steps. A session mid-turn makes its feature busy for the scheduler whatever an ask left in another session record says, so preemption no longer stops it as waiting on a person. A person's own workspace (no `autonomous: true`) whose question is under 5 minutes old (`STARVE_MS`) ranks as a person's, so a quick answer mid-stage costs no restart. Past that it waits on a person, and a gate's start takes its room. An autonomous workspace's question gets no grace.

## 0.126.2

### Patch Changes

- 22240ca: SW-1483: `.werkmeister/bin/claude-probe` grades a permission check itself. A clean run prints `denials: 0`, not `denied: none`, so `^denied:` matches only a real denial. `--expect allowed|denied` prints PASS or FAIL and exits 1 on a mismatch or a probe error. `--ab <a.json> <b.json> <cases>` runs each `<expect-a> <expect-b> <command>` line under both settings files with stub `werkmeister` and `w9r` first on PATH, writes temp-HOME login dotfiles so a login shell keeps them first, refuses to run unless it does, and counts allowed only when the stub ran. A workspace gets the new copy when `werkmeister workspace init` next writes its scripts (generator: `packages/werkmeister-core/src/temp_home.ts`, `CLAUDE_PROBE_SCRIPT`).

## 0.126.1

### Patch Changes

- 1deaa2d: The first stage of every ICM work type (Reproduce included) and the JIT `w9r-research` skill now say to learn what a generated `~/.werkmeister` file holds (`env.sh`, `config.yaml`, the Caddyfile) from its generator in the werkmeister source, `_ENV_MAP` for `env.sh`, or from one generated under a temp HOME, never from the person's real file; a comment or changeset that says what such a file holds cites the generator's file:line (SW-1421).
- b6f2a18: `pr open` / `pr gate` / `feature up --service` (SW-1431): when a start that waited for capacity cannot bring back the containers the wait stopped, the error now names the service it waited to start. When some are still stopped, it lists them and says the cause is capacity, not the change, so a rerun retries. When all are running again but `docker compose up --wait` did not report them ready, it says so (not "still stopped: none") and asks to check their health with `werkmeister feature logs` before rerunning.
- d921605: `pr gate` / `pr open` (SW-1435): a row whose container Docker restarted (or something recreated) while it ran, so its `docker exec` ended with `No such exec instance`, now reads `<container> restarted while this row ran: … rerun werkmeister pr open` and the gate exits 75, as for a container stopped under a row (SW-998). It no longer lands as a failure of the change.
- d1d6ef6: `pr gate` / `pr open` (SW-1437): an approved `skip_tests.<svc>` now skips that service's test row and its baseline row whether its container is up or down. Before, a running container ran the skipped tests anyway, and a stopped one failed the baseline row, so a local `web`/`api` service could not get through either way. A branch-rewritten `test:` is still refused (SW-627).
- 6937993: In a JIT workspace, "review this", "code review", "review the last commit" and "review my PR" now go to `w9r-review`, which loads the standards and decision notes and then runs `w9r-ponytail-review` for the quality pass; the vendored `w9r-ponytail-review` description no longer lists those phrases (SW-1449).
- 5763e02: `pr gate` / `pr gate --tests` / `pr open` (SW-1459): a branch with an unfolded `fixup!`, `squash!` or `amend!` commit now fails a `fixups` row before lint and the tests, saying "unfolded fixup commits: run `werkmeister pr autosquash`…, then rerun the gate", instead of running every test row and then failing the revert check with advice to rebuild the commits. A failed revert row (`pr gate --revert-only` too) leads with the same line when such commits are present.
- 9a1b149: SW-1460: an autonomous workspace with no issue now gets a pre-approved `werkmeister issue create --project <KEY>:*` rule, so a headless run can file a follow-up without a permission prompt. `<KEY>` is the one project `issue create` accepts there: workspace.yml `project:`, else the default project, else the only one. If none of those resolves, there is no rule. The rule is generated only when the workspace's own workspace.yml is autonomous, never for a person's workspace that `pr watch` wakes. In an autonomous workspace, `issue create` now also refuses a `--body-file` under a dot-path (`.env.<service>`, which holds secrets, `.werkmeister/`, `.git/`; symlinks included), and a `--relates` key outside the workspace's own project. The autonomous deny list adds `Read(/.env.*)`, so a run can't copy those secrets into an issue some other way.

## 0.126.0

### Minor Changes

- c8453c6: SW-1458: workspace PRs no longer stall at a merge queue that requires every review thread resolved. `pr watch`'s review wake lists each unresolved thread with its id, and the new `werkmeister pr thread [repo] <thread>` replies to it and resolves it: `--fixed <sha>` (the commit must be on the PR head), `--declined "<reason>"`, or `--outdated "<note>"` (it first checks the commented line is gone at the PR head). `--ask "<question>"` leaves the thread open and shows it at `/check-in`. ICM workspaces pre-approve it. `pr status`, `pr open` on an already-open PR and the install-check skill's `queue-pr.sh` name `<n> unresolved review threads: <links>`, and `queue-pr.sh` refuses to queue until there are none. Resolving needs the `repo` scope on a classic `gh` token (`gh auth refresh -s repo`), or Pull requests: Read and write on a fine-grained one.

### Patch Changes

- 5b4586a: `werkmeister feature open`, the `open-feature` MCP tool and the dashboard's feature browser, given no url, open the first of the workspace's own routed services instead of the first routed host on the machine, which could be another service's or a remote host. When none of the workspace's services is routed they ask for an explicit url and name the services (SW-1451).
- 6deaa7a: The feature URL in `.werkmeister/werkmeister-context.md` comes from the same service config `werkmeister feature up` routes from, so a `feature_router.hostname` that the workspace branch's own fragment pins shows there too, not the registry's host (SW-1452).
- 3bcb2f6: The werkmeister repo's `werkmeister-install` container retries its docker, docker-compose and kubectl downloads (`curl --retry 3 --retry-all-errors`), so one dropped connection or DNS failure no longer fails `werkmeister feature up`. The docker archive is downloaded to a file before it is extracted: a download cut short used to leave a broken `docker` binary that every later `feature up` kept (SW-1453).
- b82e944: SW-1470: main-branch coverage from two repos that both have a package of the same name no longer keeps only one. `metrics rebuild` records each CI coverage row's GitHub repo, and the Metrics tab and `metrics-trends` key such a package as `<owner>/<repo>/<package>`, so each repo gets its own row and the coverage means count both. A name only one repo has keeps its plain key.

## 0.125.2

### Patch Changes

- 370b284: `--work-type` on `workspace new` and `workspace init` accepts a repo or user workflow type (a folder in `.werkmeister/workflows/`), not only the built-in types. A value that isn't lowercase and hyphen-separated is refused, as in the Create form (SW-1469).

## 0.125.1

### Patch Changes

- ae21e7b: The CLI banner, man page and package description call Werkmeister a human-gated software factory instead of a multi-feature concurrent development orchestrator.

## 0.125.0

### Minor Changes

- b1b323a: New built-in ICM work type `w9r-extension` for declarative werkmeister extensions (a skill, an ICM workflow or a services.yaml fragment): design, build (proved through `with-fixture-workspace`), then the built-in propose stage. Pick it with `--work-type w9r-extension` or in the Create form (SW-1164).

## 0.124.5

## 0.124.4

### Patch Changes

- fa8f1a7: `werkmeister standards check` validates the standards of only the archetypes some service uses. An unused archetype that names a missing module prints a warning and no longer fails the check; the MCP `standards` tool returns it in a new `warnings` field (SW-1446).

## 0.124.3

### Patch Changes

- 7604f93: The feature workflow's `02_spec` contract has a new step for a change to generated or user-facing text. Beside that text in `spec.md`, the spec cites the code line that defines each literal value (a cookie name, a flag, a path) and each condition the text states. A value copied from the ticket is checked there too (SW-1455).
- 7a4e070: An icm workspace now gets the `w9r-ponytail` and `w9r-ponytail-review` skills its stage contracts invoke: `werkmeister workspace init` writes them into `.claude/skills/`, `werkmeister skills check` names each missing or stale skill file and exits 1, and `werkmeister skills sync` writes them back. Before, icm init wrote no skills, so the contracts' `w9r-ponytail` steps failed with "Unknown skill" and `skills check` said nothing. Run `werkmeister skills sync` in an icm workspace created before this release (SW-1457).
- 26e99af: An autonomous workspace with no `issue_id` can now file follow-ups with `werkmeister issue create`. Before, it refused every project with "files only in its own issue's project (none set)". It now files in the project its `workspace.yml` names (`project:`), or, when it names none, the machine's default project, else its only project. It still refuses any other project and still needs no `--relates`. A workspace with an issue still files only in its issue's project (SW-1443).

## 0.124.2

### Patch Changes

- 6aa49d8: `werkmeister pr --help` now says on the `gate` line that a branch not yet pushed, behind its base but able to rebase with no conflict and no generated file changed on both sides, passes the base row with a note, and that `pr open` does the rebase and reruns the tests.
- 4d09af6: Workspaces carry the ponytail skills themselves (`w9r-ponytail` and `w9r-ponytail-review`), so a machine that still has the ponytail Claude Code plugin loads the same coding rules twice: once from the plugin when a session starts, and again when the workspace's `w9r-ponytail` skill is invoked. You can remove the plugin with `claude plugin uninstall ponytail@ponytail`. First run `werkmeister skills sync` in any workspace created before the skills were added. `werkmeister machine setup` does not remove the plugin for you.
- 3637f8b: When the Docker engine client fails to load or the daemon can't be reached, the MCP `status` tool now returns a tool error, `Can't reach the Docker engine: <cause>`, instead of a normal result with every workspace and the infra `unknown` (the error still carries the workspace rows, so the dashboard keeps who needs you); `werkmeister feature down --all-features` fails with the same message and exits 1 instead of printing "No active features to stop."; the `/workspaces` pane's infra chip and the dashboard name the cause. `getWorkspaceStatuses()` returns it as a new `engineError` field (null when Docker answered), and `werkmeister-core/docker` exports `readProjectContainers()`, which keeps the cause that `projectContainers()` drops (SW-1423).
- f89b0d7: Grouped-run stage contracts and PR rule 5 now say to fold a fixup that changes a `linguist-generated` file (a man page, the CLI reference, a snapshot) with `werkmeister pr rebase --autosquash <repo>`, which regenerates at each commit, instead of `werkmeister pr autosquash`, which refuses that fold (SW-1426).
- 27b7864: The fix, exercise, implement and refactor stage contracts now say to check `docker ps` and start the service's container with `werkmeister feature up --service <name>` before the first container test, in the same words as the propose stage, so a run whose container the idle reaper stopped during a human check doesn't fail its first `docker exec` (SW-1430).
- 4a2535a: The implement, exercise and refactor stage contracts now send person-run browser checks to the routed host, `https://<service>.<local domain>/`, with the workspace's `X-Feature` cookie (set by `open-feature` with an explicit `url:` or by the `/__werkmeister` selector), and allow the container's `localhost:<port>` only as a deviation recorded in `exercise.md` with its reason (SW-1438).

## 0.124.1

### Patch Changes

- e1f2e16: `werkmeister machine setup` asks the workspace repo question with the configured repo listed first and preselected, labelled current. It then lists the workspace repos your GitHub login and orgs actually have, found by their README, whatever their name. Before, it offered a guessed `<owner>/sandbox-workspace` for each owner, preselected the first guess, and never showed a repo with another name. For an owner with no workspace repo, setup offers to create a private `werkmeister-workspace` with the workspace scaffold, and asks before creating it.

## 0.124.0

### Minor Changes

- e8570a4: `overrides.github_org` is gone, and `machine setup` no longer asks "GitHub org for service repos". Each registry repo's owner now comes from its clone's `origin`, so the repos can belong to different orgs: `open-prs` searches every owner among them, a bare `repo#12` issue ref takes that repo's owner, the GitHub tracker spans each repo under its own owner, and standards' canonical-example links point at each repo's real URL. A GitHub board takes its owner from the project's `tracker.org`. Setup drops an existing `github_org` from `config.yaml` the next time it writes it.
- 162ac63: Every workspace's tickets now come from a project, and each project has its own tracker. A Jira project carries its own Atlassian Cloud site (https, default port) and email, with one API token per site in `secrets.env` as `JIRA_API_TOKEN_<SITE>`; a GitHub project takes an `org`, `repos`, both or neither. Add, list, remove and default them with the new `werkmeister project` command (`project env <name>` exports a project's Jira login for scripts), and in `machine setup` section 5, which is now "Projects" (`--check` shows one sign-in line per project). The triage and next-wave skills get their Jira credentials through `project env`.

  Existing machines migrate by themselves in `machine setup`, `machine config` and `machine migrate`: the `jira:` site and email move onto the project, the token is renamed, every workspace gets its `project:` stamped, and the old machine tracker becomes a project named `main` when one is needed. A Jira machine that never had a token gets an incomplete `main`; `werkmeister project add main` completes it.

  Removed: `overrides.issue_tracker`, `overrides.issue_statuses` (now `issue_statuses` on a project), the `jira:` block, a bare `JIRA_API_TOKEN` in `secrets.env` and the Atlassian MCP / `claude` CLI fallback. `JIRA_BASE_URL` / `JIRA_EMAIL` / `JIRA_API_TOKEN` in the environment now apply only to the project whose site is `JIRA_BASE_URL`. An issue ref that fits two projects is an error asking for `--project`.

  After upgrading, restart open Claude sessions and the daemon (`werkmeister daemon restart`): a process started before the upgrade doesn't know about per-project trackers.

### Patch Changes

- 3500d22: The ingress block in `/etc/hosts` is now marked `# BEGIN werkmeister ingress` / `# END werkmeister ingress`. An existing `sandbox` block is read as the same block: `machine setup --check` reports it as stale, and the next `machine setup` rewrites it in place with the new markers.
- 45b3c99: `werkmeister machine setup` now works on Linux. It installs Telepresence by downloading the release for your system and chip to `~/.local/bin`, with no Homebrew or sudo needed. It also installs a systemd user unit (`~/.config/systemd/user/werkmeister-daemon.service`) that keeps the host daemon running: the unit starts the daemon at login, restarts it after a crash and when a new build lands, and `daemon status|install|uninstall|restart` work with it. A Linux machine without a user systemd keeps the `infra connect` start. On an Intel Mac, the manual Telepresence install line now names the right build.
- 200fd31: Workspaces now carry the two ponytail skills they use, as `w9r-ponytail` and `w9r-ponytail-review` (vendored from DietrichGebert/ponytail v5.3.3, MIT). `w9r-implement` loads `w9r-ponytail`, and the ICM review step runs `w9r-ponytail-review`, so a machine without the ponytail plugin no longer loses the coding rules or falls back to a hand review. `werkmeister machine setup` no longer offers the ponytail plugin, and devcontainers no longer install it. A plugin already installed is left alone. Run `werkmeister skills sync` in an existing workspace to add the new skills.

## 0.123.1

### Patch Changes

- c184cf9: `workspace close` no longer deletes a workspace folder when `docker compose down` fails. It stops with the compose output and keeps the folder (and its `compose.yml`), so closing again tears the containers down. Before, the folder went and the close reported ok while the containers stayed, and came back with the next Docker start.

## 0.123.0

### Minor Changes

- af5ab37: A `react-19` archetype for React 19 web services: `node-web`'s standards plus a `react-19` module (`ui, config, testing, react-19`), `context7`, and the `vercel-react-best-practices` skill. `werkmeister machine detect` picks it when a web package's `react` range starts at 19 or above. An archetype can now list `skills:`, bundles from `apps/cli/infra/archetype-skills/` that `workspace init` copies into the workspace's skills folder. The registry check (`standards check`) needs a `react-19` module in your standards tree once you upgrade, even if no service uses the archetype yet (SW-1428).

### Patch Changes

- e599dcd: `werkmeister pr push` now pushes a rewrite of the workspace's own PR branch that no conflict flagged: a CI fix folded into its ticket's commit, or a branch `pr rebase` moved onto a newer base. It leases on the PR head it reads itself and refuses unless the branch holds the same PR commits by subject, each kept or modified (none dropped or added), and the branch once held that head, so a session finishes its own auto-fix without a hand force-push. `pr autosquash` now folds a pushed branch too and names `pr push` next (SW-1062).
- 1545e17: `werkmeister workflow export` of a workspace that isn't autonomous keeps each stage's custom self-check (the built-in `propose` stage's "ask the person to approve each PR file"), taken from the workspace's template when the stage's human check is unchanged. Before, the export had no `## Self-check`, so an autonomous run of it fell back to the generic one without a warning. Where the human check was edited, the command now warns instead (SW-1121).
- b5ccf9a: `werkmeister issue ready` on a GitHub Projects board no longer lists an issue another workspace claimed. A claim adds the `status: in progress` label but leaves the card in the board's ready column, so `/next-wave` on a second machine made a second workspace for it. The board's cards now keep their labels, and the list leaves out those with the project's `in_progress` or `in_review` label, as it already did without a board (SW-1323).
- f98a7ab: Grouped PRs: the implement and propose stage contracts now say to run the repo's `Format:` command on a fixup's own files before committing it, so formatting stays in the commit that owns the lines. When `pr gate`'s revert-alone row fails only because a later commit reformatted a commit's lines (the conflict is whitespace only), it now says "formatting only" and names the two-fixup fix (SW-1355).
- 5fd55c7: `with-fixture-workspace --gate ws init …` no longer inits twice: the `ws` alias counts as init first, like `workspace init`. The usage hint now says `--gate` runs init itself instead of showing a `--gate workspace init …` example (SW-1408).

## 0.122.3

### Patch Changes

- 8239511: The generated `.werkmeister/bin/with-temp-home` now unsets the caller's werkmeister path overrides: `WERKMEISTER_CONFIG_FILE`, `_CACHE_FILE`, `_SERVICES_YAML`, `_PORTS_YAML`, `_MODEL_PRICING_YAML`, `_CERTS_DIR`, `_WORKSPACES_ROOT`, `_REPOS_ROOT` and `_WORKSPACE_CONFIG`. `configPath()` reads `WERKMEISTER_CONFIG_FILE` before HOME. So when a caller exported it (a test helper or a shell), a temp-HOME run used to resolve `~/.werkmeister` to the real one; the overrides `env.sh` exports had the same effect. Now the command's config and home are under its temp HOME. Existing workspaces get the new wrapper at their next `werkmeister machine migrate` or `workspace init` (SW-1364).
- f2de929: `with-fixture-workspace --gate` now runs `workspace init --no-build` itself before the first step, unless that step is already `workspace init`. Before, a bare `--gate pr gate --tests` always failed with a `start lib: No compose.yml found` row: the gate re-runs the kept `demo-lib` container's setup one-shot from compose.yml, and only init writes that file. A failing `lib` test still fails the gate (SW-1367).
- 4738fd9: `with-temp-home --claude-token` with an empty token, run outside a Claude session, now says why: `CLAUDE_CODE_OAUTH_TOKEN` is empty in this process, and a zsh assignment without `export` does not reach it. It also gives the fix: check the copied token's length with `printf '%s' "$(pbpaste)" | wc -c`, then run `CLAUDE_CODE_OAUTH_TOKEN="$(pbpaste)" sh <script>` as one line. The host-script rule in the ICM stage contracts and `werkmeister-context.md` now gives the person those same two lines for a token probe, instead of a bare `sh <path>` with the token "exported" (SW-1392).
- 1d9c4a6: The ICM bugfix and incident exercise stage now says how to rerun a reproduce probe the fix stage moved to `stages/01_reproduce/output/` when it imports package dependencies: node can't resolve them there (`ERR_MODULE_NOT_FOUND`), so copy it back into the package folder it was written in, run it with the command `repro.md` recorded, then delete the copy (SW-1404).
- fb55d52: The `werkmeister` command now starts node without `--preserve-symlinks`, whether that flag came from `NODE_PRESERVE_SYMLINKS` or `NODE_OPTIONS`. With it, node kept pnpm link paths, and Docker commands such as `pr gate` failed with `Cannot find module 'docker-modem'`; the MCP server's GitHub ingest failed the same way loading `@aws-sdk/client-sqs`. Other `NODE_OPTIONS` are passed on unchanged (SW-1412).
- 75aa786: `werkmeister pr gate` no longer fails a branch that isn't pushed yet and is behind `origin/<base>` when the rebase would apply with no conflict. It checks with `git merge-tree --write-tree`, which moves no ref or file, and passes the base row with a note that `pr open` rebases the branch and reruns the tests on the result. The lint and test rows then run on HEAD as it is. If the rebase would conflict, or a `linguist-generated` file changed on both sides, the row still fails with the `git -C <repo> rebase origin/<base>` to run. Before, you had to rebase by hand, fix any commit hash the PR file named and rerun the whole gate (SW-1415).
- 274e20a: The ICM review step (feature and refactor implement, bugfix and incident exercise) now gives the review subagent a fallback when `ponytail:ponytail-review` is not installed: review `git diff` and the untracked files by hand, group findings as Must fix / Should fix / Nice to have, and say which route it took, which `review.md` records (SW-1416).
- 061dde0: The ICM bugfix and incident reproduce stage no longer conflicts with the run limits when the repo's `Format:` command needs a container that is not up: it leaves Format to the fix stage's format step, which runs once the container is up, and notes the deferral in `repro.md` (SW-1417).
- e9dff41: `werkmeister feature status` (and `infra status`) now prints `Can't reach the Docker engine: <cause>` and exits 1 when the Docker engine client fails to load, the socket is missing, or the daemon doesn't answer within 10 s. Before, it exited 0 and showed an empty state: infra "not running", "No active features" and the caches "not created". werkmeister-core exports the check as `assertEngine()` from `werkmeister-core/docker` (SW-1419).

## 0.122.2

### Patch Changes

- 2eedce0: `werkmeister pr gate` starts service containers again. Its `start` rows failed with `Cannot find module 'docker-modem'`: inside the gate, Node's module loader resolved dockerode to its pnpm link path, where its dependencies aren't found. dockerode now loads from its real path, which also covers a CLI run with `NODE_PRESERVE_SYMLINKS=1` or `--preserve-symlinks` (SW-1385).
- dfd7bd2: `werkmeister pr gate` now asks for a Mac-load rerun for only one gate run per PR file. After that run, a red test row that ends with the Mac over `budget.host_load_mac` stays red, with `not rerun, this PR file had its Mac-load rerun` and the load note, until a gate of that PR file passes. Before, a real failure could exit 75 run after run while the Mac stayed busy (SW-1389).
- 372b6f4: The generated ICM stage contracts that write `exercise.md` now say that the results table goes under its own heading (e.g. `## After the fix`), never under the `Baseline` heading. The gate skips the Baseline section, so a table left there failed `pr open` with `has no PASS row` (SW-1393).
- cdbe512: `werkmeister pr gate` test-row memory reservations (SW-1396):

  - A row reserves its container's limit from `compose.gate.yml` first, the branch's settings the gate starts it with, then from `compose.yml`.
  - It now writes its reservation before it counts other gates' reservations, and drops it while it waits. Two gates whose checks ran within milliseconds could both start before.
  - Each reservation is `~/.werkmeister/gate-rows/<container>-<pid>.json`, one per gate, so a second gate in the same workspace no longer overwrites or deletes the first's.

- 97cc846: `werkmeister pr gate --tests` now stops on a failed exercise or review table check before any lint or test row, as `pr gate` does. Before, it ran every row (about 15 min) and only then failed on the table (SW-1397).

## 0.122.1

### Patch Changes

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
- 0e1b139: `werkmeister pr rebase --autosquash` now folds `fixup!` and `squash!` commits and runs the repo's `regenerate:` at each commit. Before, the CLI dropped `--autosquash` before it reached the rebase, so it ran a plain rebase and printed `nothing to rebase` whenever HEAD already held `origin/<base>` (SW-1384).
- 96a0d72: `werkmeister machine config` and `machine setup` no longer rewrite a `config.yaml` that doesn't parse. Before, they read it as empty and wrote back only the settings they set, so paths, jira, ingress, projects and every other section were lost. Now `save()` refuses over a file it can't read or parse, or whose top level isn't a mapping, and the command exits 1 with `Could not read config.yaml, nothing changed: <reason>`. `machine setup` stops before its first question (SW-1386).
- 4fe3aa5: ICM bugfix fix stage, step 10: after editing a command's help text or docs, regenerate what the repo builds from them with its own docs command and run its docs check; before `pr gate --tests`, also run every test file that mocks or covers the touched command or module, not only the new test file (SW-1395).

## 0.122.0

### Minor Changes

- fdf2997: github-ingest serves a small allowlisted group from one stack. `werkmeister machine ingest-login` signs in with the GitHub App's device flow and stores a refresh token in secrets.env instead of an AWS key pair. With `github_ingest.broker_url` set, the daemon trades that token each hour at the broker's new `POST /session` for 1-hour keys that reach only the user's own queue, and logs `github ingest: sign-in expired; run werkmeister machine ingest-login` when GitHub rejects it. The ingest Lambda now sends each event to every subscriber of its repo, as well as the shared queue, and drops subscriptions on App uninstall, repo removal and revoke. Key-pair machines keep working until cleanup.

## 0.121.0

### Minor Changes

- c868578: New `werkmeister issue assign <ref...> [--to me]` gives each issue to the person signed in (Jira and GitHub), leaves one someone else holds and reports it, and reads each assignee back instead of searching. `/next-wave` runs it on every lead and open group member before it creates the first workspace, and its wave table shows the assignee (SW-1304).
- 9cc8332: `werkmeister pr gate` and `pr open` now save each code worktree's uncommitted changes, untracked files included, to `refs/werkmeister/wip/<workspace>/<time>` in its source repo before any row runs, without touching the worktree or its index, and print the ref in a `snapshot` row; the last 5 per workspace are kept (SW-1350).

### Patch Changes

- ec4e604: `werkmeister machine config --check` now fails when `overrides.workspace_repo` is a repo `gh repo view` cannot see, when `<repos_root>/sandbox-workspace` is not cloned, or when its origin is another repo, each with the command that fixes it; `werkmeister machine setup` reports the same unseen repo (SW-1365).
- 961becb: `werkmeister pr rebase` (and `pr rebase --autosquash`) run the registry's `regenerate:` in a throwaway container, a `docker run --rm` of the service's image, instead of `docker exec` in the service container. The throwaway container mounts only the worktree at `/app` and the feature's own volumes (its `node_modules` and pnpm tools), and takes only `PATH` and `COREPACK_*` from the service's env. It has no Docker socket, no `~/.werkmeister`, and none of the pnpm store or turbo cache volumes that every workspace's container shares. The check that the service container's `/app` is this worktree stays, and so does `with-temp-home --clean-home` (SW-1368).
- 0879bb2: One live Claude session per workspace (SW-1369). The SessionStart hook records the session's `claude`/`codex` pid. A session that starts while another one in the workspace is alive is told which session holds it (and the question that session is waiting on, if any), and stays read-only (every tool except reads is denied) until the holder exits; then it carries on as the holder. A record whose pid has died is cleared at the next session start, so a crashed session blocks nothing. Headless turns (`claude -p`, `claude-send`) are never held.

  New `werkmeister internal session-live <dir>`: exits 0 and names the holder when the workspace has a live session, with or without `--remote-control`. next-wave's `start-rest.sh` uses it instead of `pgrep --remote-control`: it skips a workspace that already has a live session, counts such sessions toward `--cap`, and confirms a start by it.

- 7284c30: `werkmeister issue create --body-file <relative path>` reads the path from the current folder, and when it is not there, from the workspace root, so an autonomous workspace's agent whose shell sits in a code worktree can still pass `stages/…/<file>.md`. The path must still resolve inside the workspace. A missing file is now refused with the path it looked at (SW-1372).
- 6e13e0d: Inside a workspace with no `--project` and no `project:`, `werkmeister issue search` and `issue ready` use the Jira key of the workspace's own issue (`SW` from `SW-1338`) before the default project, so on a machine with no `projects:` entry `werkmeister issue search <words>` searches the workspace's project (SW-1374).
- 6339132: `werkmeister issue search` and `issue ready` take a Jira project key as `--project` (`--project SW`), as `issue create` does, and no longer fail with `no project` on a machine with Jira set up and no `projects:` list in config.yaml. A `projects:` name still works, and a key matches the project that tracks it. Search, ready and create share one project lookup, so they agree (SW-1375).
- 45647b4: `werkmeister pr open` retries the workspace record-branch push once, 10 s later, when it fails the way GitHub's one-off SSH failures do (`Could not read from remote repository`, as the code push already retries, SW-410). When the retry fails too, the line says that close-out (`werkmeister workspace close`) pushes the record branch, so there is nothing to do now. The code PR still opens either way (SW-1377).

## 0.120.5

## 0.120.4

### Patch Changes

- 2ca1657: New `werkmeister pr rebase --autosquash [repo]`: folds each `fixup!` commit onto the merge-base as `pr autosquash` does, and runs the repo's registry `regenerate:` at each commit as `pr rebase` does, so a fixup to a generated file (a snapshot) no longer leaves a stale line-merged copy in each later commit. The pre-approved `pr autosquash` runs no branch code: when its fold changes a `linguist-generated` file and the repo has a `regenerate:`, it refuses, rewrites nothing, and names `pr rebase --autosquash`, which asks before each run (SW-1346).

  PR rule 5 names `pr rebase --autosquash` for a rebase over per-ticket commits that each change a generated file, before the hand recipe.

- dab3800: `werkmeister pr rebase` now runs the registry's `regenerate:` step under `with-temp-home --clean-home`, as the pr gate runs its tests: a regenerate step that writes a werkmeister home in its temporary HOME fails the rebase, which is aborted and leaves the branch as it was. The `pr rebase` help says what that guards and what it doesn't (the container still mounts the real `~/.werkmeister` and the Docker socket), and no longer says ICM workspaces pre-approve it: no mode does (SW-1358).
- 41ca1df: The two checks that a name is one of the workspace's own worktrees are one function now, carrying the checks of both. So `werkmeister pr push`, `pr autosquash` and `pr rebase` also refuse a worktree folder that is a symlink leading out of the workspace, and every `pr` step skips a PR file whose `worktree:` starts with a dot. `werkmeister issue ready` and `issue search` share one project lookup (SW-1359).

## 0.120.3

### Patch Changes

- 750aa1c: `werkmeister pr gate --revert-only` runs only the gate's revert-alone row (git in a throwaway worktree, no lint, tests or containers). Grouped ICM runs now run it after each ticket commit, and research flags a ticket that renames or moves code across 10 or more files, to go last or alone.
- 6f986b7: `pr gate`'s test rows now run under a time limit: 1800 seconds by default, or a service's new registry `test_timeout:` (a whole number of seconds). When it runs out, the test command and every process it started are killed inside the container, and the row fails with `timed out after <N> s and was killed`, naming where the limit came from, with the log tail as for any red row. Before, only the host's `docker exec` was stopped after 30 minutes, with no reason given, and the test kept running in the container (SW-1338).

## 0.120.2

## 0.120.1

### Patch Changes

- 65f9a54: `issue start` no longer writes outside the workspace. Its CLI check reads origin's `main` with `git ls-remote` instead of fetching into the CLI's linked checkout. When origin's `main` is a commit that checkout hasn't fetched, it says "can't tell" with the fix, rather than guessing. Each worktree's sync fetches without `--prune`, so it no longer deletes the remote-tracking refs other workspaces on the same source clone read (SW-1281).
- f6b1f81: New `werkmeister pr rebase [repo]`: rebases the workspace's own clean branch onto its local `origin/<base>`. When the branch changes a `linguist-generated` file, it runs the repo's new registry `regenerate:` command at each rebased commit, in that service's container, and amends the result in. Each commit then keeps a correct snapshot instead of a stale line-merged one. `regenerate:` is read from the machine registry only. It runs only in a container whose `/app` is this worktree. The conflict wake and PR rule 5 point to the command; no mode pre-approves it, since `regenerate:` runs the branch's own build (SW-1292).
- 3bdd38e: `issue view --attachments <dir>` can rerun into the same folder: an attachment an earlier run saved as `<id>-name` is reported as already saved and not downloaded again, where the third run used to fail with EEXIST. A failed attachment is reported and the others are still saved; the command exits 1 after the loop (SW-1296).
- 8bf22d0: The /workspaces pane's core child no longer fails to start when werkmeister-core prints to stdout while it loads (SW-1308). It now skips lines until its `{ ok, sock }` handshake, within the same time limit as before.
- 5072553: `workspace new` refuses before making anything when there is no `sandbox-workspace` clone under `repos_root`, naming the fix (`werkmeister machine setup`, or the `git clone`). It used to make a plain folder with only a warning, and that folder's record had no branch. On such a folder, `issue start` and `pr gate` now fail, and `pr open` says "no git repository" instead of "detached HEAD". `workspace close` keeps a folder like that whole in `~/.werkmeister/handoff/<name>/<name>-record.tgz` before deleting it. Before this, its stage outputs were lost (SW-1309).
- 9c6c850: New `werkmeister issue search <terms...>` lists a project's open issues matching the words (Jira `text ~`, GitHub issue search). The post-mortem skill runs it before filing, and comments on a matching open ticket or files with `--relates` to it, instead of filing a parallel ticket. When `pr status` moves an issue to Done, it searches its title. An open ticket that names the full path of a file the PR changed gets a comment saying part of it may have shipped. One naming only a file's basename, or matching only the words, is printed. A later `pr status` comments nothing again (SW-1312).

## 0.120.0

### Patch Changes

- 61ae8fb: SW-1317: with no `k8s_forward_port` in the registry, the `w9r-k8s-forwards` container now idles (and reports healthy) instead of exiting on its empty forward table and restart-looping, so `werkmeister infra connect` no longer lists `k8s-forwards` as down.

## 0.119.3

## 0.119.2

### Patch Changes

- 2ff9efa: SW-1075: `werkmeister machine migrate` now removes a leftover `~/.werkmeister/slots.json` (and `--check` names it); other commands no longer check for it on every run.
- 565fbc0: SW-1132: the CLI colours its output only on a terminal that shows colour (`NO_COLOR` turns it off there). Piped output, logs and agent transcripts get plain text unless `FORCE_COLOR` is set.
- 3bfc531: SW-1173: a command that fails to load, a `config` whose model tiers can't be read, and a failed issue-tracker check in `infra connect` now also write an error line, with the error, to the machine log; the terminal text is unchanged.
- 3709467: SW-1178: a command that fails with a coded error writes one error line to the log, with the error's stack, instead of two. The reporter's `error()` takes `{ tee: false }` for a caller that has already logged the error.
- 6cac635: SW-1179: the services-fragment schema accepts a service's `stages:` text (SW-190): `research`, `spec`, `implement` and `exercise`, each non-empty text. A fragment that uses per-service stage text no longer fails schema validation.

## 0.119.1

### Patch Changes

- e77ce99: SW-1277: `werkmeister pr gate --tests` now runs the exercise.md and review.md table checks when those files exist, each as its own row, so a result cell that is not exactly `PASS` or `FAIL` (or a review.md with no PASS row) fails at the gate instead of first at `pr open`, after the PR file is approved. The other PR-file checks stay skipped, and the run still needs no PR file.
- 974a722: SW-1293: the wave recorded by `install-check`'s `check.sh --pull` relaxes `werkmeister issue start`'s CLI check only while the wave runs: while a `focus` workspace has not merged, shipped, been abandoned or closed out (check-in's wave-end rule). After that, a single ticket started between waves is checked against `origin/main` again, and a stale read says the wave has ended. Core exports `waveRunning`. `check.sh --pull` now writes `wave.json` where the CLI reads it, beside `$WERKMEISTER_CONFIG_FILE` when that is set, not always under `$HOME/.werkmeister`.
- e1bc788: SW-1321: `werkmeister budget fits --wait` checks again before it explains a "doesn't fit", so room that frees between a poll's fit check and its explanation now prints "fits" instead of a second, contradictory "doesn't fit" showing the room free. Another start taking the room within that second check can still leave a stale explanation; the fit decision itself is unaffected. Its test frees the room once the command has said why, instead of after a fixed 1 s sleep, so it no longer fails under load.

## 0.119.0

### Minor Changes

- 072c809: SW-1320: creating a workspace (`werkmeister workspace new`, the create form, the MCP `create-workspace` tool, `/next-wave`) now moves its issue, and each `group:` member, to In Progress as the last step, with the comment `Workspace <name> created on <machine>.`, so a second machine's next wave no longer picks up the same ticket. A create that fails moves nothing. `werkmeister issue start` then leaves the status alone, and cycle time still starts there. `werkmeister issue ready` for a project without a board lists only issues not yet started: Jira `statusCategory = "To Do"`, GitHub open issues without the project's `in_progress` or `in_review` label; the `/next-wave` skill's no-projects query matches. `werkmeister workspace abandon --keep-open` on GitHub now removes the issue's `status:` labels, so the parked issue shows up in later waves. A GitHub Projects board still lists a claimed issue in its ready column until its card is moved (follow-up SW-1323).

## 0.118.1

### Patch Changes

- 98c842c: `with-fixture-workspace --engine` points the fixture's `DOCKER_HOST` at a fake Docker Engine that shows the feature's services running on slot 1 and takes `pause`/`unpause`, so `workspace init --no-build --then feature pause demo` gets past `Nothing to pause` to pause's hooks check; its calls print as `--- engine calls`. A `--workspace` file that sets `harness` is still refused, and the message now names `workspace init --harness <h>`, the way to get a non-claude fixture (SW-1290).

## 0.118.0

### Minor Changes

- 62f7bab: SW-1221: a new `ci.job` metrics event. When `pr status` or `pr watch` logs a PR head's `ci.result`, it also logs one `ci.job` per GitHub Actions job of that head, with the Actions `run` id, the `job` name, `duration_ms` from the job's start to its end, and `result` ok or error. The times come from the PR's check list the pass already reads, so no extra `gh` call is made. The event is described in the events schema.
- 93bc623: The dashboard's Metrics tab draws a cumulative flow diagram: how many workspaces sat in each Flow column (working, ready, PR open, awaiting release, done) at the end of each day or week, as stacked areas, with each bucket's counts on hover (SW-1107). The `metrics-trends` MCP tool gives every row, and each `byVersion` entry, a `flow` field with those counts and an `abandoned` count. A merge in a repo that ships without a tag counts as done at the merge; `done` and `abandoned` count from the range's start.
- aff361e: SW-1220: `werkmeister budget fits <workspace> [--wait] [--json]` says whether a workspace's `feature up` would be admitted now with nobody queued, using the scheduler's own sizing and admission (the Mac's load over `budget.host_load_mac` counts as doesn't fit). A fit reserves its cost for 10 minutes or until its containers run, so a session started on it counts before its first `feature up`. Exit 0 fits, 75 not yet, 1 never fits. Core exports `fitsNow`. The next-wave skill's `start-rest.sh` starts the rest of a wave in rank order as the budget fits, at most 4 sessions at once.

### Patch Changes

- d79cc40: A done workspace card whose session left no time now reads `idle` instead of a dangling `idle since`, in the /workspaces pane, the VS Code view and the dashboard (SW-1276). The docs' pane image now shows a time on every card.
- 75e6afc: The /workspaces pane and each session's band no longer start a fresh werkmeister-core node process on every refresh (SW-1283). Each session now keeps one long-lived core child for its polled reads, which answers on a private Unix socket. Before, each poll cost about a second of CPU, around 2 cores with seven sessions open. The child restarts when it exits or when the CLI is rebuilt or upgraded. Button actions (connect, close-out, create) still run in a child of their own.
- d58979e: SW-1284: the `w9r-k8s-forwards` container no longer gets all of `~/.werkmeister/secrets.env` as its `env_file`, so the Jira token and the `GITHUB_INGEST_*` AWS keys no longer show in its `docker inspect` or `docker exec env`. It gets only the two keys its entrypoint reads, `MONGO_PASSWORD` and `MONGO_USER`, when secrets.env sets them. The change reaches a running forwarder the next time `werkmeister infra connect` recreates it.
- d0fe9f4: SW-1295: `werkmeister feature up` on a workspace with no `compose.yml` (init found no free slot) writes it for the slot `up` already holds, instead of allocating a second time. When that second allocation timed out (many `up`s at a wave start), `up` went on to start containers with no `compose.yml`, and the context file said the ports were pending while a slot was held.
- 6e4c9ea: SW-1302: `werkmeister feature up --service <name>`, and a queued service start when it is granted, warn about `/etc/hosts` only for the routed hostnames of that service and the services compose starts with it, not every route in the registry. `feature up`, `feature down` and `infra proxy-reload` still check every routed hostname.

## 0.117.1

### Patch Changes

- abd9629: SW-1247: `with-fixture-workspace --then-write <path> <text>` is a step that creates (or replaces) a stage output, `stages/<stage>/output/<name>.md` (never a `pr-*` PR file), in a folder that already exists, such as `stages/<first>/output/decisions.md`, so a gate exercise can seed the follow-ups check. `--then-append` still refuses a missing file.
- 237df2a: SW-1255: `with-fixture-workspace` usage says `feature up`, `pr gate` and `pr open` need the compose.yml only `workspace init` writes, with the working forms `workspace init --no-build --then feature up` and `--gate workspace init --no-build --then pr open`.
- 44c5f2c: SW-1262: `with-fixture-workspace --pr-field` and `--pr-line` imply `--gate`, the only fixture with a PR file to put them in, so `--pr-field url=https://github.com/o/app/pull/1 pr status` runs instead of exiting 2.

## 0.117.0

### Minor Changes

- 64d9492: SW-122: workspaces no longer export `SANDBOX_FEATURE`, the pre-SW-106 name for `WERKMEISTER_FEATURE`. It is gone from the generated `.env`, the compose environment, `werkmeister feature test`'s env and turbo's `passThroughEnv`, and the own-container guard reads only `WERKMEISTER_FEATURE`. A Playwright suite or script that still reads `SANDBOX_FEATURE` must read `WERKMEISTER_FEATURE`; an existing workspace drops the old line at its next `werkmeister workspace init`. The feature-test skill's host command now sets `WERKMEISTER_FEATURE` (the scaffolded config never read the old name). `machine migrate` now lists any workspace whose `.env` has no `WERKMEISTER_FEATURE`.
- 334f9cb: SW-964: Jira attachments. `werkmeister issue view` lists an issue's attachments (name, size, type; `--json` carries them as `attachments`), and `issue view --attachments <dir>` saves them into `<dir>`. Each download is built on the configured Jira site from the attachment's id, so the token never goes to a URL the tracker returned, and a file name can't write outside `<dir>`. `workspace init` writes an `## Attachments` list into `.werkmeister/issue.md`, so a brief points to an attached mockup instead of calling it unavailable. GitHub issues have no attachments (their files are links in the body). The SDK exports `IssueAttachment` and the optional `IssueTrackerStrategy.downloadAttachment`.

### Patch Changes

- 50c24dd: SW-1155: `workspace init` with no free feature slot now still writes `.werkmeister/werkmeister-context.md` in full (How to validate, Test commands, container names), with only the slot, host ports and localhost health check marked pending. Once a slot frees, `werkmeister feature up` (and the PR gate) writes `compose.yml`, `.env` and the context file's ports itself, so the workspace no longer needs a `workspace init` rerun. When `feature up` moves a feature to another slot, it now rewrites the context file's ports too.
- 6297680: SW-1162: `werkmeister workspace serve --dashboard` seeds its temp HOME with the worktree's own built seed (`apps/cli/dist/dashboard-seed.js`), run in a throwaway container with no network, instead of the installed CLI's. A seed change on a branch now shows in that branch's dashboard check.
- cad8e5f: SW-1171: when an autonomous workspace stops without asking, its guessed Needs-you text is the reply's last paragraph holding a `! ` command for the person, not whatever paragraph ends the reply (often test results).
- a36c5d5: SW-1204: on the dashboard's Metrics tab, each ICM stage keeps one colour by name in every range and version, and a mixed feature and bugfix range shows no two stages in one colour.
- 231eda2: `with-temp-home --claude-token` logs in only the `claude` on PATH, with the caller's `CLAUDE_CODE_OAUTH_TOKEN`, and keeps the temp HOME for it and everything it starts. A generated `.werkmeister/bin/claude-probe` runs one `claude -p --output-format json` turn and prints its result and `permission_denials`, failing on "Not logged in" or output that is not JSON. The host-script rule says a real-claude probe uses them and never the real HOME, and an autonomous run denies the flag.
- 7e6a488: SW-1226: a `werkmeister workspace serve --dashboard` killed with SIGKILL (a task stop) no longer leaves its Docker network, containers or seeded HOME behind: a detached watchdog removes them within a few seconds of the serve process going away.
- 7ed2032: SW-1244: `werkmeister machine migrate` now commits what it regenerates in each workspace (`.werkmeister/bin/with-temp-home`, `with-fixture-workspace`, `.claude/settings.json` and its permission record) on the record branch as `chore: regenerate workspace scripts`, and a `workspace init` rerun commits the two scripts with the contracts. A running workspace's record branch no longer shows generated files its session didn't write.
- c1a9a62: SW-1256: `budget status` and the pane's `budget` tool now read the Docker VM's load at most once every 5 minutes (was 1), so an open pane no longer starts a `docker run alpine` probe every minute on the machine whose load it reports. Admission and `with-temp-home` read the load as before.
- 2d69908: SW-1257: inside a workspace, a bare `werkmeister feature up`, `restart` or `stop` (and the other commands that default FEATURE from a `.env`) reads only the workspace root's `.env`, never one in a subfolder. Bare `up` and `restart` refuse `FEATURE=infra` from a `.env`, as `stop` already did; pass `infra` or use `werkmeister infra up|restart`.
- cfdd89f: The ICM 02_spec contract of a grouped PR says to put each ticket's new tests in a test file of its own, so `werkmeister pr gate --tests` can revert each commit alone.
- 42a00f0: SW-1261: `werkmeister issue start`'s CLI check now accepts the commit the current wave started from. `install-check`'s `check.sh --pull` records it in `~/.werkmeister/wave.json` once the registry syncs, and a dev link that contains it reads current however far `origin/main` has moved since, so a mid-wave start no longer stops on "N commits behind origin/main". A link older than the wave's commit still reads stale; with no wave recorded, the check compares with `origin/main` as before.

## 0.116.0

### Minor Changes

- 5d0a7cb: SW-1231: claude workspaces now keep their instructions in `AGENTS.md`, like every other harness, and `CLAUDE.md` becomes the one line `@AGENTS.md`. Claude Code loads that import on every version, even under a folder that has its own `CLAUDE.md`, which turns off Claude Code's native `AGENTS.md` fallback. Re-run `werkmeister workspace init` in a workspace to migrate it. Its old `## Handoff Notes` are kept as a note.

### Patch Changes

- e3e7e86: SW-1014: a Jira status move (`issue start`, `pr open`, close-out) reads the issue with one request again. The parent epic's description is fetched only where it is shown: `werkmeister issue view`, `.werkmeister/issue.md` and the create form's issue prompt.
- d049355: SW-1021: the generated PR rules (rule 3) and the ICM test and gate steps now tell the agent to give the person a background run's absolute log path and a `! tail -f <log>` line in the reply that starts it, and never to run `tail -f` itself. Each record commit after a gate run stages `.werkmeister/logs/gate-*.log` by name, so the per-row gate logs reach the record with `gate-run.log`.
- d1ba462: SW-1036: `werkmeister issue create --help` and the CLI reference now say `--body-file -` (stdin) is not taken in an autonomous workspace, and the refusal says to write the body to a file in the workspace. Stdin stays refused there on purpose (SW-815).
- ab2270f: `werkmeister feature stop --help` and its man page name `werkmeister internal session-end` and `werkmeister internal reap <minutes>` for the stops that run without a person, instead of `--if-idle` and `--idle`, which `feature stop` rejects.
- e2aa403: SW-1050: the ICM reproduce stage's step 5 now asks that a fix which keeps, holds or defers something until another party acts gives the hold a time bound, names what happens when it expires, and tests a case past the bound.
- 0358d4f: SW-1060: creating a grouped workspace (`group:`) now reads each member ticket. The issue extractor gets them beside the lead, with the rule that the grouped PR covers every one, and the starting prompt (and so `BRIEF.md`) gets a `### <KEY>` acceptance-criteria subsection per member, taken from that member's ticket. A non-goal line that names a member is dropped. A member that can't be read is named in a warning and left out.
- ec72a63: SW-1066: the ICM bugfix and incident `03_exercise` contract now runs the code review before it asks the person for any manual result, and every stage that hands the person a host script first has a fresh review subagent check that script, so a script the person runs on the host is reviewed code first.
- b2d0163: SW-1085: `werkmeister issue start <ref>` now starts that issue instead of ignoring the ref, and `issue start <ref> --attach` records it as the workspace's issue in `.werkmeister/workspace.yml` without rerunning `workspace init` or touching `stages/`. With no ref and no workspace issue it warns instead of printing `[ok] Issue: no issue`. An autonomous workspace pre-approves only the bare `issue start`: a ref or `--attach` asks the person.
- 467ee37: SW-1093: the ICM review step no longer leaves every other Should fix as it is. A Should fix the exercise reaches (a browser check, a CLI run) is checked there first and fixed when the exercise confirms it.
- ba67a4b: SW-1103: the ICM probe rule and `werkmeister-context.md`'s probe form now say the `with-temp-home` load-time guard is for a one-off probe only, never for a test file in the repo, whose suite sets its own temp HOME.
- 4eb12fc: SW-1125: `werkmeister pr autosquash` runs its rebase, and `issue start` its worktree fetch, with `maintenance.auto=false` and `gc.auto=0`, so neither starts an automatic gc or maintenance in the source clone that every workspace's worktree shares.
- fbb17de: SW-1134: removing a workspace (`werkmeister workspace close` or `abandon`) now deletes its local `<user>/<workspace>` branch, and any `<user>/<workspace>-*` follow-up branch, in each source clone once the handoff has pushed it, so closed workspaces no longer pile up local branches. Close-out still deletes a merged branch on origin.
- de11c9f: SW-1137: a workspace's managed `.gitignore` now lists the runtime files the agent-state code writes (`.werkmeister/last-stop.json`, `paused.json`, `resume-nudge.json`, `waiting.json` and leftover `*.tmp` files), so an idle stop, a pause or a capacity wait no longer leaves the record branch dirty. Existing workspaces pick the rules up on their next `werkmeister feature up`.
- a034dfe: SW-1146: the ICM review step (feature and refactor implement, bugfix and incident exercise) now has the agent ask the person about each Should fix that is a correctness or security defect in the change's own code (fix now, file a ticket or leave) before `review.md` is approved, instead of leaving it in silence.
- e17affe: SW-1232: `werkmeister pr status` leaves glob members of a changesets `fixed` group (such as `@acme/*`) out of `release_packages`, so a merged PR no longer waits forever on a tag for the glob and stays "partially released".
- 33c6969: SW-1238: `werkmeister-context.md` now prints a repo's lint chain as its own `Lint:` command under the repo commands. The ICM fix and implement test steps run the tests the change reaches plus that `Lint:` command before `werkmeister pr gate --tests`, not the full test row, which the gate runs once.
- eb4af89: `werkmeister feature up` refuses a repeated `--service` instead of starting only the last one named: run one `feature up --service <name>` per service (SW-1252).
- 21806c5: SW-923: `werkmeister pr push` now reports whether recording the pushed head on the record branch worked, so a failed record push is no longer silent.
- c667fba: SW-927: `werkmeister workspace new` checks every code repo before it creates the workspace root: the repo must exist, be a git repo, have an `origin` remote and resolve a base branch. A repo with no `origin` now fails up front with a message that names it and gives `git remote add origin <url>` and the push, instead of failing in `workspace init` with "Could not determine default branch" and leaving a half-made workspace.
- 846aa08: SW-929: `werkmeister workspace init` skips the image build, with an info line, when the workspace has no service outside the on-demand profile, instead of ending with `no service selected` and a "images may be incomplete" warning. A workspace with a local service still builds, and a real build failure still warns. On-demand services keep building when they first start (the PR gate starts only the ones a change reaches).
- 846504e: SW-936: `werkmeister workspace init` reads each worktree's own `.werkmeister/services.yaml` over the registry when it checks which repo owns a listed service, as compose generation already does, so a service a branch adds no longer gets a wrong "Unknown service(s) in workspace.yml" warning.
- e1e6f14: The `werkmeister-core/sdk` entry now exports the types its public members use, so callers can name them: `AbandonedSpend`, `Activity`, `ActivityId`, `AgentChip`, `AgentState`, `Board`, `CheckInRow`, `ClaudeSessionSignal`, `Conflict`, `ContainerStatus`, `CostlyTicket`, `CountedPercentiles`, `CrashLoop`, `Distiller`, `Finding`, `FindingKind`, `FlowCard`, `FlowColumn`, `FlowColumnReport`, `GateRowKind`, `IssueComment`, `IssueKind`, `IssueParent`, `IssuePoint`, `IssueRef`, `IssueUpdate`, `MetricsRange`, `ModelRollup`, `ModelUsage`, `NeedItem`, `NeedKind`, `NeedSource`, `NewIssue`, `OpenPr`, `Percentiles`, `Phase`, `PhaseId`, `PrWatchScheduleOptions`, `RepoPr`, `ReviewStatus`, `RunningContainer`, `SchemaProp`, `ServiceHealth`, `SessionSignal`, `SessionUsage`, `SetupPlan`, `SlowTicket`, `StageTrend`, `Stalled`, `StalledReason`, `Started`, `StartedBy`, `SuiteTrend`, `TicketCost`, `TicketTimes`, `TimelineEvent`, `TrackerAuth`, `TrendBucket`, `TrendRow`, `TrendSlice`, `UsageRollup`, `UsageStatus`, `UsageTotals`, `WaitCause`, `WaitSeconds`, `WorkspaceState`, `WorkTypeColumn` and `WorkTypeSlice`.
- 299b5f4: SW-945: the Jira API token lives in `~/.werkmeister/secrets.env` as `JIRA_API_TOKEN`, no longer as `jira.api_token` in config.yaml, which people and agents read to check a setting. A token left in config.yaml still works and moves to secrets.env the next time werkmeister writes the config; one already in secrets.env wins. `machine setup` writes a token typed at its prompt to secrets.env.
- c9c5a34: SW-946: `machine setup` and `machine migrate` run against a relocated `WERKMEISTER_CONFIG_FILE` leave launchd and the crontab alone: the PR watch schedule and the daemon agent are skipped ("WERKMEISTER_CONFIG_FILE is not the default home"), as under a temp HOME or the fixture.
- 179eba6: SW-957: `machine config --write` and `machine setup` against a relocated `WERKMEISTER_CONFIG_FILE` (or under a temp HOME) leave the Claude Desktop config alone and print `left alone (<reason>)`; `machine config --check` reports no Desktop drift there, as for `~/.zshenv` (SW-866).
- 5ad686f: SW-970: `machine setup` pulls `alpine:3` on macOS and Windows, the image the Docker VM load probe runs, so the probe's 4 s cap no longer spends itself on a first pull and the scheduler reads the VM's load from the start. A failed pull is an optional warning; `--check` reports a missing image without pulling it.
- ea4a59f: SW-974: the install check (and the plugin's SessionStart `--fix`) reports a dev link off `main` as drift, naming the branch and its commits not on `origin/main`, or saying it is already there when squash-merged. It only warns: no fetch, no branch switch.
- 1125dda: SW-975: `internal branch-cli` says `checking and running <dist>` before handing over to the branch build, which may still refuse a stale build, and it refuses with exit 2 when no `.werkmeister/workspace.yml` is above the cwd instead of treating the nearest git checkout's parent as a workspace.
- f620f05: SW-994: the triage scripts (`report.py`, `rank.py`, `apply.py`) take Jira credentials the way the CLI does: `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN` from the environment first, then the `jira:` block of config.yaml and the token in secrets.env, both beside `WERKMEISTER_CONFIG_FILE`. With none of them they exit naming both places, not with a traceback.

## 0.115.1

### Patch Changes

- a581131: SW-1225: rule 5 of the generated `pr-rules.md` and the `pr watch` conflict wake now say to run `werkmeister pr push <repo>` as a plain command from the workspace root, with no `cd … &&`, pipe or redirect, and why: a Claude Code allow rule matches only when every segment of the line does, so any extra segment sends the line to auto mode's classifier, which can refuse it as a force-push.

## 0.115.0

### Patch Changes

- e3460ee: Autonomous workspaces now pre-approve `werkmeister feature stop` and `werkmeister feature stop <own feature>` (and the legacy `stop` spellings), exact, so the implement stage's stop and the run limits' stop after `pr open` no longer prompt. `stop infra` and another feature's name still ask. As any stop does, it frees the feature's capacity, so a waiting workspace may start. A bare `feature stop` now refuses `FEATURE=infra` read from a `.env`; `werkmeister infra stop` stops shared infra (SW-1215).

## 0.114.0

### Minor Changes

- 5fa4338: SW-1236: on macOS every start the scheduler admits (`feature up`, `feature up --service`, the gate's container starts, the queue's grants) waits while the Mac's own 1-minute load is over `budget.host_load_mac` (default 4 × CPUs, `0` off), says `host load N is over L (budget.host_load_mac)`, and preempts nobody; the daemon starts a waiter held by load once the load falls. `budget status` shows each load's reading beside its limit: the JSON's `host_load` is now `{ vm: { load, limit }, mac: { load, limit } | null }` instead of the VM limit alone, and the text reads `Docker VM load 3.1 (limit 24), Mac load 23.5 (limit 48)`.

### Patch Changes

- cbbc304: SW-1182: `werkmeister metrics rebuild` now tags in place a `stage.done`, `pr.open` or `pr.merged` line that an earlier rebuild logged without the record branch's `run_id`, so a same-named run's late `pr.merged` stops leaking into a run's slice on machines that rebuilt before SW-1158. Lines from branches with no `run_id`, and every other event, are left byte for byte.
- f928474: When `gh pr create` or the push fails inside `werkmeister pr open`, it reads githubstatus.com (5 s timeout) and, if Pull Requests or Git Operations is not operational, adds a line naming the component and its status, saying nothing was created and to retry once githubstatus.com shows it operational. If the status call fails, nothing extra is printed (SW-1198).
- 0d245fc: SW-1235: the daemon logs a scheduler op (lease, allocate, admit, grant, ...) still running after 30 s, with when it started and its op and feature, and again when it ends with how long it took, so a client's 120 s `did not answer in time` can be traced in `~/.werkmeister/sandbox-mcp.log`.
- 0594887: SW-1246: a capacity grant's "continue" (`Capacity freed: … Continue where you left off.`) now reaches a session that was mid-turn when it landed, such as one waiting on its own question: in Claude Code the session hook adds it as context to the question's answer or to the next prompt, instead of deleting it as stale on that prompt. OpenCode's hook passes no context back, so there it is still lost, as before. A grant 21 s into an open question had left a CLI session idle for 5.5 h over a feature that was already up.

## 0.113.1

### Patch Changes

- 1984443: `feature up --help` and `internal wait-load --help` say which of a workspace's containers keep running while it waits: a queued whole `up` runs none, a `--service` or gate start in an autonomous workspace stops its set and starts it again once admitted, and the host-load waits stop and pause nothing. Stop is used rather than pause because a paused container keeps its memory and still holds its queue room. The `wait-load` help no longer says macOS waits on memory only: it reads the Docker VM's load (SW-741).

## 0.113.0

### Minor Changes

- 6d82d39: `pr gate` now times its rows and tests so a slow suite can be told apart from a slow gate or a capacity wait (SW-1101). Each `gate.row` in the metrics event log carries a `row_kind` (setup, lint, test, release or checks). A container start that passes now writes its own `start <service>` row, so its capacity wait no longer counts in the next row, and the load wait before a row's one retry is recorded as `wait_ms` instead of row time. The gate runs each row with `TURBO_RUN_SUMMARY=true` and writes one `test.run` event per turbo task: package, task, `duration_ms`, `cached`, and the test and failure counts from the package's `coverage/run.json`, which `scripts/coverage-run.mjs` now gives a `failures` count. The `metrics-trends` MCP tool adds gate minutes by row kind, test minutes per package (p50, p90) and range-wide `suites`. The dashboard's Metrics tab charts gate minutes by row kind, test time per package, the five slowest suites and the gate first-pass rate, and flags a suite whose p50 rose 25 % and 30 s over its previous three weeks.
- f71ac50: A `repo.components` entry in `.werkmeister/services.yaml` can be `{ description, paths }` as well as a plain description: `paths` are repo-relative prefixes whose files belong to that component. The triage skill now lists the code each new ticket names (`report.py`'s "Code named in new tickets" section). It maps those files to a component through `paths`, and, when a code-graph MCP is connected, it uses the MCP to find same-code tickets, overlap with running workspaces and linked tests (SW-1209).
- 305fa85: SW-272: push wakeups reach sessions opened in the Claude desktop app. After a GitHub event, the daemon's pass leaves a stamp in `~/.werkmeister/pr-push/`, and the werkmeister mod in a running desktop session runs that repo's pass within about 15 s instead of waiting for its 10-minute pass. Several desktop sessions run one pass per stamp between them.

### Patch Changes

- 60d3c74: SW-1185: the werkmeister plugin's Stop guard now blocks while any stage output still has a `status: proposed` line, not only until one AskUserQuestion is answered. One answered batch of 4 no longer lets the rest of the proposed items go unasked. After a block, it blocks again while the count keeps falling. A stop with as many items left as at the last block counts as a gate the person deferred, and goes through. It no longer reads the session transcript.
- 013380b: SW-1188: the ICM review brief now also tells the review subagent never to read, list or write the real `~/.werkmeister`, the host daemon or another workspace. Anything it needs from them, it asks for or reproduces under a temp HOME. Before, the brief only made writes a Must fix.
- 621730a: `werkmeister pr open` reuses a passing tested gate on the same HEAD, `origin/<base>` and lint and test commands, with a clean tree, so it runs only the PR-file, base, clean, revert and release rows. A failed `gh pr create` keeps the record, so a retry no longer reruns the tests. A passing `pr gate --tests`, `pr gate` or `pr open` writes the record (`.werkmeister/logs/gate-pass-<worktree>.json`), and a failing one deletes it. The fixture gains `--create-fails`, which makes the fake `gh pr create` fail (SW-1197).
- f02b567: SW-1208: the ICM stages that settle a design (01 reproduce, 01 research) now ask, in their pre-approved-input step, whether a widened path runs with no person present (headless, unattended, a relay or callback). If it does, it gets the unattended deny floor unless the design says why not. So the decision is made at 01, not found at review.
- 238d5be: SW-1213: while a `werkmeister pr gate` runs, it keeps `.werkmeister/gate-running` in the workspace: written at start, touched every minute, removed when the gate ends. The werkmeister plugin's Stop guard stays quiet about proposed items while that file is under 3 minutes old. So a stage turn that ends to wait on its gate is no longer told to ask its proposed review.md. The first stop after the gate ends is. A marker left by a killed gate stops counting after 3 minutes. The file is in the workspace's managed `.gitignore`.
- ab4449b: SW-1214: the install-check skill's `queue-pr.sh` now waits on a PR that something else already put in the merge queue (`already queued (position N)`) and exits 0 when it merges, instead of failing with `could not be queued`.
- c6aa1cb: `werkmeister infra stop`, `infra restart` and `infra down` exit 1 when Docker or compose fails, instead of 0 after logging the error, so a script or agent checking the exit code no longer takes a failed stop for a success (SW-950).
- 89f1282: SW-952: `werkmeister pr status` counts every public member of a changesets `fixed` group in `release_packages` when a PR's changeset names one of them, so a release where only `werkmeister-core` failed to publish reads `partially released`, not shipped.

## 0.112.2

### Patch Changes

- 7abfd4c: SW-1196: the telepresence runners `_run` and `runAsyncRunner` share one error mapping (a missing binary is 127, a timeout is 124, anything else, an abort included, is rethrown), and tests now cover both runners. Behaviour is unchanged.

## 0.112.1

### Patch Changes

- 1ef16d3: SW-1156 follow-up: when a resumed workspace's Claude session can't be found (for example, a workspace folder outside `workspaces_root`), `werkmeister feature resume` no longer fails after the containers are already unpaused. "Continue" waits for the session, as it does for a session with no recorded mode.

## 0.112.0

### Minor Changes

- 4796103: SW-1099: the dashboard Metrics tab charts stage and ticket time. It shows p50/p90 minutes per ICM stage per bucket (one line per stage), a stage heatmap, the bottleneck stage with its share of stage time ("03_implement: 54% of stage time"), each stage's time split into waiting on a person, waiting on capacity and working, and lead time from the first turn to merge and to release, with the five slowest tickets linking to their Flow timeline (`#flow/<workspace>`). Every chart follows the version filter. `metrics-trends` stages gain `totalMinutes`, `personMinutes`, `capacityMinutes` and `workingMinutes`, and each row and version slice a `slowest` list. Flow's scatter now shows cycle time only; lead time moved to Metrics.
- 22ea5d0: SW-1172: three more metrics events. `containers.healthy` is logged when `feature up` finds every container of the set healthy as compose returns, with `duration_ms` from the start of the up. `ci.result` is logged once per PR head, by the first `pr status` or `pr watch` pass that sees all its checks finished, with `result` ok or error and `duration_ms` from the first check's start to the last one's end. `session.start` and `session.stop` are logged when a workspace's Claude session starts (new, or resumed after it ended) and ends. Each one carries the run's `run_id` and is described in the events schema.
- 58f58de: The PR status refresh can read GitHub as the werkmeister GitHub App (SW-584). With `app_id` under `github_ingest:` in `~/.werkmeister/config.yaml` and the App's private key as `GITHUB_APP_PRIVATE_KEY` (one base64 line) in `~/.werkmeister/secrets.env`, each refresh's per-PR `gh pr view` runs with an installation token as `GH_TOKEN`. That covers `pr watch` (the daemon's event passes and the 10-minute schedule), `pr status`, the MCP status action and close-out. Those reads count against the App's rate limit, not yours. Every other `gh` call still runs as you. If the token can't be minted, or the App's view fails, the read runs as you, logs a `warn` line, and the App is skipped for that repo owner for 10 minutes. Without both settings nothing changes. `ghs_` tokens are now scrubbed from log lines. Setup: `docs/github-ingest.md`.

### Patch Changes

- ebe3f89: SW-1099 follow-up: on the dashboard's Metrics tab, a stage's waiting/working bar and its "% waiting" no longer overstate waits when a person wait and a capacity wait overlap. The bar now sums to the stage's time, and each minute waited counts once. A slowest ticket with no release time reads "to merge".
- 893ac90: SW-1135: `workspace serve --dashboard` runs the seeded dashboard in a throwaway `node:22` container on an internal Docker network, mounting only the worktree's `apps/cli/dist` (read-only) and the seeded HOME, with only `127.0.0.1:<port>` forwarded to it; the containers and network are removed when it stops. It now needs Docker.
- 302fe96: SW-1139: in a grouped workspace, `werkmeister pr gate` (and `pr gate --tests`) has a `revert` row. It reverts each commit in `origin/<base>..HEAD` alone in a throwaway worktree off HEAD, then removes it, and fails naming each commit that conflicts (`<sha> <subject>` and the files). The ICM commit stages tell a grouped run to put each ticket's new tests in a file of its own and keep tickets off adjacent lines. Single-ticket workspaces get neither.
- 80f094c: SW-1143: when a stage contract drifts, `werkmeister skills check` also names a service's `stages:` text in the registry (after `werkmeister registry sync`) as a cause, not only a werkmeister upgrade. A malformed `stages:` entry prints as one `[err]` line from `skills check` / `skills sync` and the MCP `skills` tool, as `workspace init` does. docs/registry-fragments.md § Stage text says `werkmeister skills sync` brings an edit into an existing workspace.
- 878ef60: SW-1144: `internal fixture --services <file>` resolves `{{home}}` and the other registry placeholders to the fixture's own temp paths, as a real registry sync does.
- 3c6eb94: SW-1147: a capacity wait no longer waits out its time when only a person can free the room. When a start can fit only if a feature that is waiting on a person with a run in flight stops, the service starts of `pr gate`, `pr open` and `feature up --service` fail `NO_CAPACITY` (exit 75) at once. Preemption and the idle reaper never take such a feature. The message names each blocking feature and the step that frees it: answer its question, or stop it from the pane (`werkmeister feature stop <name>`). A queued plain `feature up` names them the same way. A holder whose run can finish, or one waiting on a person with nothing running, still waits as before. `with-fixture-workspace --running` takes a 7th column, `asking` (`0` or `1`), which parks that holder's session on a question.
- a7ee107: SW-1149: a signal to `with-temp-home` now reaches the command it wraps: it ends that command and removes the temp HOME, instead of waiting for the command to finish on its own. The command still reads the caller's stdin.
- 81ec17f: SW-1151: `werkmeister feature status` and `statusSnapshot().summary.available_slots` now count free slots the way the slot allocator does. A slot leased to a workspace whose containers are stopped, not yet up or queued counts as held. Before, status counted only features with containers, so it could show 12 slots free while `feature up` found none.
- 9bfad24: SW-1153: under a test runner, werkmeister's telepresence runners refuse a bare `telepresence` unless WERKMEISTER_TELEPRESENCE_BIN names an absolute stub, so a test can no longer reach the real binary and end the host's daemon.
- 11d9614: SW-1156: resuming a paused workspace whose Claude session ran in auto mode continues it headless in auto mode, instead of `acceptEdits`, which refused the git and `werkmeister` commands auto mode had approved. With nobody watching that turn, it also gets the deny rules unattended runs get (no daemon, infra or machine commands, no `docker rm`). A session in any other mode, or with no recorded mode, is no longer continued headless: "continue" waits for the session to be opened, and resume prints `its last mode was <mode>; a headless turn can't ask for approval, so open the session to continue (claude --resume <id>)`. `claude-send` to an auto-mode session also keeps auto mode.
- 9c4562d: SW-1157: every ICM human check tells the agent, before it ends the turn, to `grep -l "status: proposed" stages/*/output/*.md`, ask every hit, and ask again when the question call errors or is interrupted. The werkmeister Claude Code plugin adds a Stop guard. In a workspace with a stage output still at `status: proposed` and no answered AskUserQuestion since the last prompt, it blocks the stop once and names the files.
- f76c2c8: SW-1158: `werkmeister metrics rebuild` tags the `stage.done`, `pr.open` and `pr.merged` lines it rebuilds from a record branch with the `run_id` in that branch's `.werkmeister/workspace.yml`. A same-named run's late `pr.merged` that a rebuild logs from now on stays out of your run's slice and out of the `metrics.jsonl` your close-out pushes. A line an earlier rebuild already logged keeps no `run_id`, since rebuild never adds a line it already has. Branches from before run ids rebuild untagged, as before.
- 3e9d473: SW-1160: the bugfix `01_reproduce` stage contract asks, when the fix changes a shared writer or adds persisted state, for each caller that writes another workspace's files or the machine's (a migrate or sweep across workspaces, a daemon, close-out), how the change reaches each, and a test per such caller.
- 93201b5: SW-1167: `internal fixture --workflow <dir>` with a folder that does not exist exits 2 naming the path and the worktree it resolved against, instead of an ENOENT stack trace.
- 9806c4d: SW-1169: the pause gate's refusal names the file it read (`<workspace>/.werkmeister/paused.json`), says the pause ends when that file is gone, and tells the agent to retry one command after Resume or a message from the person before reporting the workspace as paused. A session reopened from before Resume had read the old refusal as current and stopped without trying.
- f65a849: SW-1177: `with-temp-home --clean-home` fails a command that wrote its temp HOME's `.werkmeister`, listing what it wrote; `werkmeister pr gate` passes it, so a test that writes there fails the gate as CI's `require-clean-home.sh` does.

## 0.111.0

### Minor Changes

- f93fcab: SW-404: werkmeister logs its errors and diagnostics as JSON lines, with Pino. Inside a workspace they go to `.werkmeister/logs/werkmeister.jsonl`; the daemon, the MCP proxy and commands run outside a workspace write `~/.werkmeister/logs/werkmeister.jsonl`, rolled to `werkmeister.1.jsonl` past 10 MB. Each line names its app, command, workspace, run, ticket and ICM stage. The default level is `error`; `WERKMEISTER_LOG_LEVEL` or the new global `--log-level` lowers it as far as `trace` and copies lines to stderr. Secrets are redacted. Close-out writes the run's log to `logs/werkmeister.jsonl` on the record branch. Workspace verbs (create, init, up, down, pause, resume, close, abandon), gate rows and slow docker builds, installs, git fetches and Jira calls are timed into the metrics event log. See docs/logging.md.
- 45cd172: The dashboard's Flow tab draws its charts (SW-783), below the board and following its range buttons: wait time by cause as weekly stacked bars (on you, capacity, PR/CI, gate retry, release), cycle time per ticket as a scatter by merge date with p50 and p90 lines and a Lead toggle, tiles for estimated cost, tokens with cache-read share, active versus wall time and turns over the range's closed runs, and agent time per day. All inline SVG, no chart dependency. The `metrics` report gains `agentByDay`: active minutes per UTC day, each session counted on its first turn's day (a closed run whose `usage.json` has no session list, on its close day).

### Patch Changes

- d8eefd3: SW-1136: the dashboard's `dev` script rebuilds its real pages, `browser.html` and `form.html`, instead of watching the missing `mcp-app.html`. In a workspace container, an edit under `src/` reruns the full UI build by itself, with no manual `pnpm run build`. Vite's own `--watch` fails every rebuild after the first, so `node --watch-path` reruns `build:ui` instead.
- d4bc1ab: SW-1145: an autonomous workspace whose session stops mid-build with no question now reads Needs you, with the reply's last paragraph shown as a guess, instead of Idle. An autonomous agent stops on its own only when it is blocked, so this catches an ask with no `?`, such as a `!` command for the person in the middle of a reply. Merged, released or abandoned workspaces, and non-autonomous ones, read as before. Every ICM stage contract also says a step only the person can take goes through the question tool.

## 0.110.1

### Patch Changes

- 5a1f9a9: Under `with-temp-home` (`WERKMEISTER_TEMP_HOME` equal to `HOME`) or a fixture run, werkmeister no longer reaches the user's telepresence daemon. `infra intercept`, `--leave` and `--status` refuse with the reason (`HOST_SESSION`) before any telepresence call, `feature down` leaves no intercept, and status reads no intercepts. The daemon runs once per user, not per HOME, so a temp HOME could switch the namespace it is connected to, detach or uninstall another workspace's intercept, or quit it (SW-1074).
- 15ddc70: `with-fixture-workspace`'s file options (`--workspace`, `--config`, `--services`, `--running`, `--fragment` and the rest) name the path they resolved and the worktree it must be under when it is outside. A host absolute path given in the container used to get only "a file under the worktree", with no hint that paths resolve against /app (SW-1083).
- 0d6dd29: `with-fixture-workspace --workflow` exits 2 on a `stages/<name>.md` that is a dangling symlink, instead of crashing with ENOENT. New tests cover a stage file and a `--then-append` target symlinked out of the worktree or fixture (SW-1119).
- c67c32f: `with-fixture-workspace --workspace-repo` seeds `<repos_root>/sandbox-workspace` as a clone of the fixture's record origin, as `machine setup` would, so `--then metrics rebuild` reads the record branch instead of failing "no workspace repo". `--pr-field url=https://github.com/o/<repo>/pull/<n>` sets the PR file's link. A `--then` step after a close-out that deleted the workspace folder runs from the fixture root; it used to exit 1 with no message (SW-1126).
- c2b4e27: SW-1140: `workspace init` gives each workspace run an id, `run_id` in `.werkmeister/workspace.yml`, made once and kept by every rerun. Every metrics event the workspace logs carries it, and a run's slice (stage times, the `metrics.jsonl` close-out pushes) keeps only lines with its own id. A teammate's run of the same name, or a late `pr.merged` or `release` from an earlier run of a reused name, no longer lands in it. Lines written before this still slice by name and the record branch's first commit.
- d697d46: SW-1142: the dashboard Metrics tab calls `metrics-trends` each time it is opened, like Flow and Health, so a workspace that closed while the dashboard was open shows without a range click. It makes no call while hidden.

## 0.110.0

### Minor Changes

- 7847fec: SW-1092: `werkmeister workspace serve --dashboard` serves the workspace's werkmeister worktree's built dashboard (`apps/cli/dist/dashboard.js`, no host install) for a stage 03 browser check. It runs on 127.0.0.1 under a fresh temp HOME seeded with a workspace in each lifecycle state, transcripts and a metrics event log, with an env built from nothing: docker, the Terminal/VS Code launcher, `claude`, `code`, `kubectl`, `gh` and `werkmeister` are stubs that log to `side-effects.log`, and `DOCKER_HOST` and the daemon address are dead. The werkmeister-dashboard Validation text names it; run `werkmeister registry sync` to pick that up. New core export `werkmeister-core/dashboard_seed`.
- b933f82: The dashboard has a Metrics tab (SW-1098), after Flow: 7d / 30d / 90d / All range buttons (30d by default) that call `metrics-trends` once per change, a version filter over each row's `byVersion` (no extra call), stat tiles (shipped, abandoned, est. cost, gate first pass) and preview charts drawn with new dependency-free inline-SVG primitives (a line with a p50–p90 band, a stacked bar, a heatmap, a stat tile). A range with no activity shows an empty state. The stage, token and test charts that replace the previews follow in SW-1099–1101.
- 1174dd5: SW-190: a service in a repo's `.werkmeister/services.yaml`, or its archetype, can carry `stages:` text keyed by role (`research`, `spec`, `implement`, `exercise`). ICM init adds it to the matching stage contract of each workspace that covers the service, under `## For this workspace's services`. A workflow's `workflow.yaml` stage can take it with `role:`, and `werkmeister workflow export` writes the built-in roles. A value over 600 characters, an unknown role or non-text fails init before it writes `.env` or any stage contract. Workspaces with no stage text render as before.
- 7801edb: SW-405: coverage goes into the metrics ledger. A new `coverage` event records one package's lines, branches, functions and statements % with its test count and duration. The PR gate logs one per package report its test rows write (`source: "gate"`), and `werkmeister metrics rebuild` imports CI's `coverage-summary` artifacts (`ci-pr`, `ci-main`). Close-out writes `coverage.json` to the record branch with the coverage of each PR's changed files. werkmeister's own gate rows now run `test:coverage`.

### Patch Changes

- 4bac916: SW-1111: `werkmeister feature logs` follows the logs only onto a terminal. Without one (a pipe, a script, an agent's Bash call) it prints the last 100 lines of each container and returns, so the command a failed start's message names no longer hangs an agent's tool call.
- ad23a04: SW-1116: `werkmeister metrics rebuild` copies a teammate's `metrics.jsonl` line as is, so a line from another version is not appended again on every rebuild. A run's slice pushed at close-out leaves out lines older than its record branch's first commit, so an earlier run of a reused workspace name no longer lands in it.
- 732d855: SW-1127: when `werkmeister metrics rebuild` can't read the record branches' `usage.json`, it keeps the old `usage-branches.jsonl` and warns, instead of writing it empty and losing the per-person and per-project usage from the `metrics` report until the next good rebuild.
- bd934b2: SW-1128: `werkmeister metrics rebuild` reads every record branch's author in the one `git for-each-ref` that lists the branches, instead of one `git log` per branch. The `metrics trends` cost and token sums now come from the same code as the `metrics` report's.

## 0.109.0

### Minor Changes

- d4e7820: Team view of the metrics (SW-1104). Close-out pushes the run's own lines of the event log as `metrics.jsonl` on its record branch. `werkmeister metrics rebuild` adds every teammate's slice to your log and caches each record branch's `usage.json` with the branch's git author email (`~/.werkmeister/metrics/usage-branches.jsonl`). The `metrics` report (`metricsReport`) now covers everyone: it adds `releases` (distinct release tags in the range, per week, for deployment frequency) and `usage.byPerson` (with lead time), `usage.byProject` (ticket key prefix) and `usage.byModel`.
- 39205f9: `werkmeister workflow export <workspace> --to <dir>` writes an icm workspace's stages as a workflow folder (`workflow.yaml` and `stages/<name>.md`) that loads back into the same contracts, hand edits kept. A workflow in `~/.werkmeister/workflows/` may now also grant `pr autosquash:*` and `workspace serve:*`, the built-ins' other two grants, so an exported built-in loads there; a repo's workflow still may not. See "Turn it into a template" in `docs/icm-workflows.md`.

### Patch Changes

- 12a61e1: Flow tab: a range click with a card open no longer refetches that card's timeline (it is the whole run either way), and showing the tab again refreshes it, so its open bars reach the current time (SW-1094).
- 8802d01: `with-fixture-workspace --workflow <dir>` seeds an ICM workflow folder (`workflow.yaml` and `stages/*.md`) at the fixture's temp HOME `.werkmeister/workflows/<folder name>/`, or with `--workflow-in repo` in its code repo, and makes the fixture an icm workspace of that type. `--then-append <path> <text>` edits a seeded workflow file (`workflow:<path>`) or a fixture `.md` between steps, so `workspace init --then-append workflow:stages/<name>.md "…" --then skills check` shows a template edited after init in one call (SW-1108).
- f5479fd: `metrics-trends`: the first row covers its whole week or day. `from` is the range's start rounded down to that bucket's start (Monday or midnight, UTC), so a chart no longer dips at its left edge (SW-1112).

## 0.108.1

### Patch Changes

- 93a7182: `pr gate` and `pr open` no longer run lint or test rows in containers that their own capacity wait stopped. After a start that waited and gave up, the gate reads Docker again: the stopped containers get a `containers` row naming the wait, and their rows print `not run: waiting on capacity` (exit 75) instead of failing with `container is not running` and a note blaming an outside stop (SW-1070).
- 10c0695: A service start that waits for capacity in an autonomous workspace no longer stops the workspace's containers while a `docker exec` runs in them (another gate's row, an agent's tests); it holds them and looks again at the next poll. When it does stop them it records why, so a gate row that finds its container stopped names that wait instead of saying werkmeister recorded no stop, and the record is cleared once the set starts again (SW-1080).
- f4c3f94: `registry sync`'s warning for a forwarded service with no `health_endpoint` also names the other fix: set it to `/health` to keep the probe, or `""` for a non-HTTP service (SW-1082).
- 4875b02: A registry `path_mappings` entry can name a list of services, so a shared package maps to the services that import it instead of touching every service in the gate. The werkmeister repo maps `packages/werkmeister-ui` to werkmeister-dashboard, werkmeister-vscode and werkmeister-core (SW-1087).
- 8c9ed2a: A workspace's logs go in `.werkmeister/logs/`, so `.werkmeister/` holds only state and config: the gate's per-row logs (`gate-<repo>-<row>.log`), and the `pr open` / `pr gate --tests` redirects that `pr-rules.md` gives (`logs/pr-open.log`, `logs/gate-run.log`). `workspace init` creates the folder, and so does a contract sync that rewrites an ICM workspace's `pr-rules.md`. `pr open` commits everything in it to the record, plus the loose logs a workspace initialised before this change still writes (SW-1091).
- 3aacd1c: New `metrics-trends` MCP tool and `metricsTrends` SDK call (SW-1097): one row per day or week over 7d, 30d, 90d or all, with shipped and abandoned workspaces, minutes per ICM stage (p50, p90), lead time from the first turn to merge and to release, tokens and estimated cost by model, cache-read share, active and wall minutes, and gate runs, minutes and first-pass rate. Every row is also split by werkmeister version (`byVersion`), so a release's effect shows. It reads the metrics event log and `usage.json` already on the machine.

## 0.108.0

### Minor Changes

- 16bfbf5: ICM workflows load from `<repo>/.werkmeister/workflows/<type>/` and `~/.werkmeister/workflows/<type>/` before the built-ins, and the create form, wizard and MCP create path accept those work types. An invalid workflow fails init with an `[err]` line before any file is written. See "Adding your own workflow" in `docs/icm-workflows.md`.
- b1ce5d1: An ICM workspace built from a repo or `~/.werkmeister/workflows/` workflow records it in `.werkmeister/workflow.lock` (source folder, `version`, content hash). After that folder is edited, `werkmeister skills check` reports `template changed since init: <folder>` and names the folder, instead of saying the context layer lags the werkmeister repo; `werkmeister skills sync` updates the lock only when it re-renders. Workspaces built from a built-in workflow get no lock (SW-1078).

### Patch Changes

- 14260fb: `werkmeister workspace close` and `abandon` write `context.md` and `context.json` into the workspace record, next to `usage.md`, and commit them on the record branch (SW-318). Per Claude Code session they record the peak context size and % of the model's window, each compaction (turn, stage, size before and after), the first-turn baseline with the `/context` breakdown by category (MCP tools per server and tool, each memory file, agents, skills), estimated tool-result tokens by tool with the 10 largest results, and the context size at the end of each stage. A summary row adds sessions, max peak %, total compactions and `context_strategy`. `closeout.md` gets a `Context:` line. The breakdown and window come from `claude -p /context` run in the workspace before removal (no model turn, no transcript left behind); without `claude` the files say the breakdown was not read and the rest is still written.
- 625a76f: `gate.start`'s `retry` counts reruns per PR file, so in a multi-repo or grouped workspace the first `pr gate` writes `retry 0` for every repo, not 0, 1, 2…. The counts live in `.werkmeister/gate-runs-<pr file>`, which `pr open` commits to the record with the gate logs, along with an older workspace's single `gate-runs` (SW-1001).
- 6926147: The dashboard has a Flow tab (SW-782): the flow board from the `metrics` tool, four columns with WIP counts, each card's stage, age and current wait, red once older than its column's p90, with 7d / 30d / 90d / All ranges. A card opens its workspace's timeline (stages, waits, gate runs, PR) and session rows; a session row opens the chat panel on that session. The `metrics` tool takes an optional `workspace` and then also returns that workspace's run as `timeline`.

## 0.107.1

### Patch Changes

- 18a19db: The dashboard's `● Needs you · N` count and its needs-only filter count what the status strip's needs chip counts: a paused workspace is left out and a workspace with only a PR need is in, and that card names the need (SW-1053).
- cb9333a: The status strip's infra chip names each service by its state, in the /workspaces pane and the VS Code strip: `infra: caddy down, k8s-forwards starting`. A service still starting no longer reads `down`, and the chip is amber while every named service is only starting; red once one is down or unhealthy (SW-1069).

## 0.107.0

### Minor Changes

- b29e983: New `werkmeister pr autosquash [repo]`: folds each `fixup!` commit into its ticket's commit with `git rebase --autosquash` onto the merge-base with `origin/<base>`, a no-op editor and hooks off, in the workspace's own worktrees. It refuses another worktree or branch, a dirty tree, a merge commit from the base and a branch already on origin. The grouped ICM contracts name it in place of the raw rebase, which auto mode refused both ways it can run non-interactively (`git -c` is denied, `GIT_SEQUENCE_EDITOR=` is refused), and every ICM run pre-approves it (SW-1059).
- db41b12: New `werkmeister workspace serve <dir>`: serves a folder inside the workspace on 127.0.0.1 at an ephemeral port (`python3 -I -u -m http.server 0 -b 127.0.0.1 -d <dir>`), and refuses one whose real path is outside it, the workspace folder itself or a dot-folder (its token and `.env` files). The ICM stage contracts name it for a static-page browser check in place of the raw `python3` line, which the autonomous deny list's `Bash(python3:*)` refused (sw-961), and every ICM run pre-approves it (SW-963).

### Patch Changes

- 5a4a58a: An `extra_services` sidecar's `health_endpoint` now reads as a service's does (SW-1056): `""` is a TCP connect, where it used to mean no healthcheck at all, so `depends_on: service_healthy` can order an app after a MySQL, MariaDB or memcached sidecar. `redis`, `postgres` and a path run the same probes a service runs (each passes when its tool is missing from the image), and an unset one is still the Redis probe.
- 1d84661: A background test or tool run past 30 minutes keeps reading as working for preemption and `feature pause`, as it already did on the workspace card: both now keep a background shell for `stalled_tool_minutes` plus 30 minutes (SW-1058).
- cbde546: `werkmeister registry sync` and `werkmeister machine setup` (and `--check`) now list each forwarded service with no `health_endpoint` (SW-1061). Since SW-939 such a service is probed as `GET /health`, so a gRPC or raw-TCP one fails its probe and the k8s forwarder restarts its tunnel every 45 s. Set `health_endpoint: ""` on a non-HTTP service. The default is unchanged.
- d7ccbd9: `with-fixture-workspace` (the CLI's internal fixture command) now reads its file flags (`--workspace`, `--config`, `--services`, `--running` and the rest) only when the running build is a worktree's `apps/cli/dist/main.js`. Under any other layout, such as an npm global install, where `../../..` of the entry was `<prefix>/lib`, it refuses every file flag (SW-1064).
- e42f4d1: While a workspace waits for capacity, the hook holds a command only when it runs `docker`, `pnpm`, `node` and the other held programs, not when a commit message, `printf`, `sed` or heredoc only mentions them (SW-1065).
- ca828cc: When `werkmeister pr open`'s auto-rebase applies cleanly but both sides changed a file the repo marks `linguist-generated` in `.gitattributes` (a snapshot, a lockfile), the base row now fails and names it before the tests run, so the agent regenerates it instead of a stale line-merge failing the test row minutes later (SW-987). PR rule 5 says the same for a manual clean rebase. werkmeister marks its JIT snapshot, man pages, `docs/cli-reference.md` and `pnpm-lock.yaml`.

## 0.106.2

### Patch Changes

- bb857c4: The pane render script finds Playwright's chrome-headless-shell in `PLAYWRIGHT_BROWSERS_PATH` or the real home's Playwright cache, so its `.png` works under a workspace's `with-temp-home` without `CHROME` set (SW-1016).
- b73433c: The /workspaces pane names a down infra service once, on the strip's infra chip; the infra line keeps `infra partial · N of M up` (SW-1043).
- 112b4e9: The /workspaces pane tab's `N need you` counts what the strip's needs chip counts: a paused workspace is left out and a PR-only need is in (SW-1044).
- 5863de8: Internal: the /workspaces pane maps a PR to the display model once, for the cards and the status strip, so the card now receives `mergeable` too (SW-1045).
- ca67044: A passing `pr gate` or `pr gate --tests` now leaves the containers it started running (row: `started … for the gate, left running for \`pr open\``), so the `pr open`after it finds them up instead of queueing for capacity again (SW-1046). The idle reaper and preemption still reclaim them. A failing gate, and`pr open`'s own gate, stop them as before; with several PR files this holds per file.
- 75d5149: A background test or gate run (`run_in_background`) longer than 30 minutes keeps reading `Running tests` (or `Running in background`) instead of dropping to idle, and gets the same `overrides.stalled_tool_minutes` limit as a foreground tool call, 90 when unset (SW-1047). A hung background run reads `stalled: idle` past that limit; 30 minutes later the card takes it for a missed exit and stops showing it.
- 1ee8d39: `with-temp-home` exports `WERKMEISTER_TEMP_HOME`, set to the temp HOME itself. The probe guidance in the ICM stage contracts and in `werkmeister-context.md` § How to validate now says that a probe that writes under `~/.werkmeister` or runs the CLI starts with a load-time guard (`if (process.env.WERKMEISTER_TEMP_HOME !== process.env.HOME) throw …`), never a `test()` check, which node:test would outlive (SW-1049).
- c0fb1fa: `with-fixture-workspace` file flags (`--services`, `--workspace`, `--config`, `--running`, `--fragment`, `--fragment-change`, `--change-base`, `--change-branch`) now resolve and are checked against the worktree of the CLI that runs, not the shell's current folder, so the pre-approved wrapper can't read a file outside the workspace from another working directory (SW-916).
- 2f2ba5d: The generated `with-temp-home` records why it keeps the caller's corepack cache (`COREPACK_HOME`): a `shortcut:` line names the limit, pnpm downloads written outside the temp HOME, and how to lift it (SW-917).
- 49dc0a4: `with-fixture-workspace` also blanks the caller's `WERKMEISTER_BIN`, `WERKMEISTER_MODEL_PRICING_YAML`, `WERKMEISTER_SERVICES_YAML`, `WERKMEISTER_PORTS_YAML`, `WERKMEISTER_WORKSPACES_ROOT`, `CHROME_BIN`, `VSCODE_BIN` and `CLAUDE_PROJECT_DIR`, so a fixture step never runs the caller's werkmeister or reads its pricing table. A test now finds every binary or path variable the core and CLI source reads and fails on one the fixture leaves to the caller (SW-918).
- 7632da2: `with-temp-home`'s failure line no longer prints `uptime: not found` in slim images without procps: it reads the load from `/proc/loadavg` when `uptime` is missing, and leaves the load out when neither exists (SW-935).
- 8a52684: A service with no `health_endpoint` now gets the same probe everywhere: `GET /health`, which the compose healthcheck already used (SW-939). The `pr gate` / `pr open` baseline row probed `/` and its k8s forward a TCP connect. An `infrastructure:` forward with none stays TCP-only, and `""` still means TCP. A forwarded _service_ with none changes from a TCP connect to `GET /health` (any answer below 500 passes), so a non-HTTP one registered without the field needs `health_endpoint: ""`, or the k8s-forwards container restarts its tunnel.
- d329530: A service's compose healthcheck now runs the probe its `health_endpoint` names, the one the `pr gate` baseline row runs, and fails when it fails (SW-940). It ended `|| exit 0`, so a local datastore read healthy before it took connections and `depends_on` ordered nothing. `""` is a TCP connect (`nc`, else bash), `postgres` is `pg_isready`, `redis` is `redis-cli ping`, and a path is an HTTP GET that passes below 500. An image without the probe's tool still passes, as before. A dependency whose probe still fails after its start period and retries (about 6 minutes) now fails `up` for the services that depend on it.
- 2c5fdf6: `pr gate` / `pr open` skip a `Baseline…` section of `exercise.md` (from its heading down to the next heading of its level or higher), so the FAIL rows that record a bug before its fix no longer fail the exercise check (SW-941). A FAIL anywhere else still fails it. The ICM contracts and the `w9r-test` skill name the heading.
- 6d626c8: `werkmeister-context.md` § Test commands now says that stopping a background `docker exec` test run ends only the client while the run goes on in the container, and how to end it there (`docker exec <container> kill -TERM -- -<pid>`), so a rerun doesn't race the old one (SW-968).
- f332481: A `pr gate` / `pr open` that waits out capacity no longer reads as a failure (SW-981). Each service's capacity wait prints once (a second attempt that waited again adds no row), the lint, test, baseline and release rows it left without a container read `not run: waiting on capacity`, and every such row is marked `-`, not `✗`. The exit stays 75.
- a38c843: `werkmeister-context.md` § Test commands now says that a `docker exec` test run ending with exit 137 and a log cut off mid-step was killed with its container (a restart, a recreate, an out-of-memory kill), not failed, and to check the container and rerun (SW-995). Werkmeister's own preempt and reap stops already tell the session (SW-856).

## 0.106.1

### Patch Changes

- 4861bad: `werkmeister issue start` now writes an `issue.start` metrics event when it moves an issue to In Progress, and the `metrics` tool starts cycle time at a workspace's earliest `issue.start`, falling back to its first turn (SW-1034). Each ticket row gains `inProgressAt`, the start it used, or null on the fallback. Lead time still starts at the first turn.

## 0.106.0

### Minor Changes

- 242cbba: New `budget` MCP tool (SW-1006): the scheduler's budget, slot leases, what each running feature holds and what each waiter needs, the same object `werkmeister budget status --json` prints, so the VS Code view and the /workspaces pane can read it from the daemon. A per-workspace token may call it, like `resources`. The CLI and the tool share one read, `budgetStatus()` in `werkmeister-core/budget_status`.
- 3e233ac: `workspaceState` now flags a stalled workspace (SW-1007). `stalled` is `{ reason, since }` or null. A workspace is stalled when the agent reads working but no session file has been written for 30 minutes (`idle`), when it has waited for capacity for more than 30 minutes (`capacity-wait`), or when it shows a `crash-loop` or `session-died` need. A question or approval waiting on a person is not stalled by itself. The new `oldestNeedMs` gives the age of the oldest needs-you item in ms. Both limits are `overrides.stalled_idle_minutes` and `overrides.stalled_wait_minutes` in `~/.werkmeister/config.yaml`, 30 when unset. The MCP `status` tool's output schema lists both fields.
- c7d71e0: New `metrics` MCP tool (SW-781), and `metricsReport` on `werkmeister-core/sdk`: for a range of `7d` (the default), `30d`, `90d` or `all`, it returns the flow board of open workspaces (working with its ICM stage, ready, pr-open, awaiting release), each card's age and current wait, each column's age p50/p90, waits by cause per week (person, capacity, PR open → merge, gate retries, release), cycle and lead time per ticket, and cost, tokens, active and wall time, turns and gate first-pass rate. It reads the metrics event log, each workspace's state and `usage.json` from the workspace record branches already on this machine; it never fetches. Cycle time starts at the workspace's first turn.

### Patch Changes

- ed40b32: The /workspaces pane shows the status strip's chips (needs you, running, waiting, infra, CI failed or conflicts) under its host line, the same as the VS Code view (SW-1010).
- a97c6a6: A granted capacity start is no longer reaped before its session hears of it (SW-1024). The workspace's own session now takes a pending "continue" (`.werkmeister/resume-nudge.json`, from a grant or Resume) as a prompt at its next band poll, not only when the root `/workspaces` pane is open. The idle reaper keeps a feature while that "continue", left less than `idle_stop_minutes` ago, is undelivered and a session is open (`kept (continue not yet delivered)`).
- ef08da5: A workspace that was open when `werkmeister metrics rebuild` ran no longer gets a second `stage.done` for a stage rebuild already logged (SW-1025). Rebuild writes no claim file, so the live sweep wrote the same stage and commit again. It now skips a filled, unclaimed stage that the log already has for this workspace's history, and claims it. Stage timings were already right; readers that count lines now see each stage once.
- 590ff65: The `budget` tool and `werkmeister budget status` read the Docker VM's core count once per process on macOS and Windows (SW-1028), not with a `docker run` on every call. A pane polling the tool every 30 s no longer starts a container per poll. A VM resized while the daemon runs keeps its old count until the daemon restarts.
- 6438e3a: Closing a Claude session no longer takes a waiting workspace out of the capacity queue (SW-1033). The SessionEnd auto-stop (`auto_stop`) now skips a workspace whose whole start is queued: its containers are already stopped, and the plain stop it ran dropped the queued start and its `waiting.json` (SW-1017).
- e1f4955: A long tool call, such as a 35-minute `pr gate` or test run, no longer reads `stalled: idle` at 30 minutes (SW-1037). Claude writes nothing to the transcript during one tool call, so while a foreground tool call runs the idle limit is `overrides.stalled_tool_minutes` in `~/.werkmeister/config.yaml`, 90 when unset. A hung run still reads stalled after that.
- 6d439fb: A preempted workspace now goes to the head of the capacity queue, not the back (SW-1039): it was admitted before every start waiting now, so the next room that frees starts it first. It still preempts an idle feature only after waiting 5 minutes, as any plain queue head does.
- d3c032f: The metrics Flow reader counts one `pr.open`, `pr.merged` and `release` line per PR (SW-997). A racing `pr watch` and `pr status` could write the same `pr.merged` line twice and inflate the PR-wait total.

## 0.105.0

### Minor Changes

- bf37394: New `werkmeister metrics rebuild` (SW-780) backfills `~/.werkmeister/metrics` with work from before the event log existed. It writes `stage.done` from record-branch stage commits, `pr.open` / `pr.merged` from GitHub's `createdAt` / `mergedAt` for each PR file, and `ask` / `answer` pairs from the Claude Code transcripts still on disk. It reads the workspace repo through a temporary bare clone that it removes on exit, and never fetches into the shared checkout. Re-running it adds nothing. `recordEvent` now returns whether the line was written.

### Patch Changes

- c63fc92: A Desktop wrap_up ask now gets its `answer` metrics event when the closing message also ends in a question (SW-1005). At Stop, the open wrap_up ask is kept instead of being replaced by a guess from the reply text, and the needs-you card shows the wrap_up question.
- 10dc619: A doc-comment slip no longer stops `werkmeister feature up` for the werkmeister repo's own services (SW-1012). The `werkmeister-install` setup container used to build every package, and docs-site's typedoc treats a missing doc comment as an error, so the install exited 4 and no container started. It now builds every other package first, and that build still fails the install. Then it builds docs-site, and a failure there only prints a warning. The docs-site test row and the lint row's `docs:sdk` still fail on the slip. When a setup container does fail, the `Failed to start …` error from `feature up` (with or without `--service`) and the gate's service starts now ends with that container's name, its exit code and its last 20 log lines. Before, the cause showed only in `docker logs`.

## 0.104.1

## 0.104.0

### Minor Changes

- 6a36c01: A Jira issue's parent epic now shows where its context is read (SW-633). `werkmeister issue view` prints `Parent: <KEY> <summary>` and the epic's description, where an epic keeps the links its stories cite. `.werkmeister/issue.md` stores the same under `## Parent`, and the workspace's `## Issue` section (BRIEF.md, CLAUDE.md) names the parent. The REST fetch asks for the `parent` field and reads the epic in one more request; when that request fails, the key and summary still show. The Atlassian-MCP fallback and GitHub issues show no parent.
- 84c6fa1: The metrics event log records questions to the person (SW-776): `ask` when a session calls AskUserQuestion, ExitPlanMode or Desktop's wrap_up with an ask, and `answer` with `waited_s` when that ask's own tool returns (or, for a wrap_up ask, at the next prompt). Other tool calls write nothing.
- dbe33fc: A `stage.done` metrics event (SW-777), with the stage and the record-branch commit that first filled its `output/`, timed at that commit. The agent-state hook writes it after the tool call that follows the commit, and close-out writes any it missed; a claim file per stage under `.werkmeister/stage-done/` keeps it to one per stage, also across parallel tool calls; `usage.json` counts an event only when its commit is in the workspace's history, so a reused workspace name does not pick up an earlier run's times. `usage.json` stage minutes now come from these events, or from that commit when there is no event, and the oldest output mtime only when the stage has no commit. A stage never counts negative minutes, and two stages committed together no longer get split by their files' mtimes.

### Patch Changes

- c6d49ed: Each gate run (`pr gate`, `pr gate --tests`, `pr open`, the MCP `workspace-pr gate`) writes a `gate.start` (run id, `retry`: the workspace's earlier gate runs) and a `gate.end` (run id, `exit`: 0 pass, 75 retry later, 1 failure) to the metrics log under `~/.werkmeister/metrics/`. The run count is kept in the workspace's `.werkmeister/gate-runs`, which `pr open` commits to the record with the gate logs (SW-778).
- 0e97ac7: The workspace card shows one state word (SW-953). The agent chip reads Working whenever the session itself works (tests, a tool, a background agent, thinking), not only after a finished turn, so it no longer says Idle beside "Thinking" or "Background agent running". The activity line is the chip's detail: it is left out when it only restates the chip (no "Done" beside "Idle"), Thinking's time is when the session was last heard from rather than when its turn began, and a Thinking silent for 30 min or more reads dim as "Thinking · last heard 40 min ago". Same in the VS Code view, the /workspaces pane and the dashboard.
- 574f224: The dashboard's Health tab lists a workspace that waits on you even when it has no containers up (SW-971), with its needs-you items, as the /workspaces pane does. A stage gate usually waits with nothing up, so it used to be missing from Health.
- 67821d2: PR rules rule 3 (SW-982): a background gate or `pr open` job takes no trailing `echo "exit $?"` (its 0 replaces the command's exit code in the completion notice), and `pr open` runs only after a `pr gate` log shows `<repo>: gate passed` for every repo.
- 6c66c97: The feature `03_implement` contract's fail-first step (SW-983) parks the change in a temporary WIP commit, never the shared stash, before the rebuild.
- 193fad7: The feature `03_implement` contract's fail-first step (SW-990) writes the change and its tests with no container and starts it at the first fail-first run: park the change in a WIP commit, check out the unfixed source, `feature up` and run the new tests, then restore the change, build and test; `feature stop` when a long stretch of editing follows.

## 0.103.1

### Patch Changes

- a4210ff: The idle reaper no longer stops a workspace whose session sits on a tool-permission prompt (SW-919). The prompt is mid-turn, often on a `docker exec` into the same container, so stopping it made the approved command fail with `container … is not running`. A question or plan prompt open for `idle_stop_minutes` still counts as waiting on a person and is reaped while others queue.
- 69f9351: `werkmeister machine clean` now removes the host-load probe containers a killed `docker run` left Created or exited (SW-969). The probe (macOS and Windows) is labelled `com.werkmeister.role=vm-load`, so its leftovers can be told apart on the shared daemon.
- dd6136b: `werkmeister feature up` starts a container compose left Created when its 20-minute limit ran out, and carries on (SW-973), instead of failing with the container sitting in Created. It leaves dependents of a failed container alone, and names a container that still will not start with the `docker start` that starts it.
- 7b9696b: A queued workspace whose containers already run is no longer held (SW-986). Before the hook denies a command as "waiting for capacity", it asks Docker whether the feature runs; if it does, the queue entry is stale and is cleared.
- d76775a: Queued sessions keep working, and an idle VM no longer queues workspaces (SW-992). A capacity wait denies only container and test commands and no longer ends the turn; `werkmeister feature up` is no longer held, so a queued session can ask again after the budget grows; and the workspaces pane keeps a grant notice it failed to send. CPUs have no default budget limit any more: a CPU limit is a cap, not use, and measured host load already gates installs and test runs. `budget.cpus` still caps the sum when set. A setup whose install stamp is current is no longer priced.

## 0.103.0

## 0.102.0

### Patch Changes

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

## 0.101.0

### Minor Changes

- e0b19e7: SW-784: usage shows active time beside wall clock. Active time is the time between transcript messages less than 5 minutes apart, so waits on a person and idle stretches don't count. It is `activeMinutes` on the `workspace-usage` tool's result (workspace total and per session, also in its text line) and on `WorkspaceUsage`/`SessionUsage` in the SDK, and close-out's `usage.json` carries it next to `wallClockMinutes` (`schema` stays 1). `usage.md` gets an `Active:` line. Two sessions open at once count their shared time once. OpenCode sessions report `null`.

## 0.100.1

### Patch Changes

- ba39ab3: `internal branch-cli <args>` runs a werkmeister workspace's branch-built CLI (`apps/cli/dist/main.js`) from the host against its real containers, with the installed CLI's root and `node_modules`; it runs only `pr gate` and `feature up`/`stop`/`status`, refuses a missing or stale dist, leaves the shared Caddyfile alone, and its `werkmeister`/`w9r` form always asks (SW-555). The werkmeister repo's install container now mounts the worktree's `werkmeister-install-startup.sh`, so a branch's change to it runs in its own containers.

## 0.100.0

### Minor Changes

- a1c71cd: SW-637: `machine setup` (and `--check`) now checks its prerequisites first: a harness (`claude`, `opencode` or `codex`), git, Node.js 22 or later, and Docker with Compose v2. On a miss it stops before the first question, writes nothing, names what's missing and how to install it, and exits 1. A missing `docker` and a daemon that can't be reached get different messages. Without `claude` on PATH, the plugin step is now skipped with a note (⚠) instead of failing setup.

## 0.99.1

### Patch Changes

- 6c00248: The scheduler sees running workspaces again (SW-972). Its Docker inspect format failed on any container with no `docker exec` in flight, so admission read "docker unavailable" and admitted every start without counting what was already running. The daemon also dropped the `gate` flag on a queued start, so a gate that released its containers to wait lost its place at the front of the queue.

## 0.99.0

### Minor Changes

- 3d5fed3: A metrics event log at `~/.werkmeister/metrics/events-YYYY-MM.jsonl` (SW-775): append-only, one JSON line per event, local only. The first events are `queue.wait`, written the first time a feature waits for capacity, and `queue.admit` with `waited_s`, written when that wait ends in an admit. Lines follow `docs/superpowers/specs/2026-11-15-metrics-events.schema.json`.

## 0.98.0

### Minor Changes

- d22467a: VS Code and the dashboard read the workspace state model (SW-558). The VS Code card shows the phase, the activity and every needs-you item, the PR poll's included; the dashboard's Health rows show the same chip, phase, activity and needs list as the /workspaces pane. The agent word (Working, Needs you, Done, Idle) is now `workspaceState.agent { id, since }`.

  **Breaking:** `WorkspaceStatus.claude` keeps only `state`: `claude.agent`, `claude.at` and `claude.question` are gone, and so is the MCP `status` tool's `claude.agent` enum. Read `workspaceState.agent` for the word and `workspaceState.needs` for what it waits on. The pre-SW-487 `.werkmeister/agent-state.json` `sessions{}` is no longer read. Upgrade the VS Code extension with the CLI: an older extension reads `claude.agent` from this daemon's `status` and its Workspaces view fails to load.

### Patch Changes

- 97a54c0: The card's `Running in background: …` label names a werkmeister command only at the start of a command, and takes a second word only for a command group: `git -C werkmeister log` reads as that command, and a command's argument is no longer read as its second word (SW-690).

## 0.97.0

### Patch Changes

- 29a14c0: SW-888: on macOS and Windows the host-load wait (a setup start in `feature up`, `with-temp-home`, the gate's retry) reads the Docker VM's load from a one-shot `alpine:3` container in place of the host's own load average, which never sees the VM (macOS) or is always 0 (Windows). A busy VM now holds back a setup start as host load does on Linux; an unreadable VM counts as not busy. `budget status` says `(Docker VM load on macOS)` or `(Docker VM load on Windows)`.

## 0.96.7

### Patch Changes

- 358991f: `werkmeister machine setup` offers the demo apps only when a kube context is set, and says why it skipped them otherwise: their backend reaches Postgres and Redis through the cluster, so without one `feature up` could not start them. Quick Start says the same (SW-641).
- 1cc32fc: The `github_ingest` AWS key pair now lives in `~/.werkmeister/secrets.env` (`GITHUB_INGEST_ACCESS_KEY_ID`, `GITHUB_INGEST_SECRET_ACCESS_KEY`) instead of `~/.werkmeister/config.yaml`, so reading the config to check a setting no longer prints credentials. `werkmeister machine config --write` and `werkmeister machine setup` move keys still in config.yaml there, and the daemon reads either place until then (SW-759).
- 9d6f002: `werkmeister machine config <args>` and `werkmeister machine setup` keep every top-level section of `~/.werkmeister/config.yaml` they don't ask about, such as `budget:`, `models:` and `github_ingest:`. Before, both rebuilt the file from a fixed key list and dropped any other section (SW-852).
- 4d1c6be: With `WERKMEISTER_CONFIG_FILE` pointing somewhere other than the default home, or with `WERKMEISTER_FIXTURE=1`, `werkmeister machine config --write` and `werkmeister machine setup` leave `~/.zshenv` and `~/.zshrc` alone and say so, and `--check` no longer reports `~/.zshenv` as drift for such a home. The default home still gets both blocks (SW-866).
- a1332f3: `werkmeister machine detect` fits Dockerfile repos better. A single-stage Dockerfile that runs `RUN`, `COPY` or `ADD` gives `dockerfile:` and a `<repo>:local` image instead of its base image. A service with no port in any source, or whose command is `sleep infinity`, is guessed `type: cli` and marked for a person to confirm, instead of `type: api` on port 3000. A compose service with no build context is matched by its relative bind mount (`.:/app`). Validation errors print as errors under "Not written", and the report names each service with no test command (SW-928).
- 5d6f6b4: Re-running `werkmeister machine detect` no longer proposes an `infrastructure:` entry for a compose datastore the fragment already runs as a local service (`image:`), matched by name or by the host the service's existing env URL uses. It no longer proposes `command: sleep infinity` for an idle type (`cli`, `library`, `extension`), which already idles (SW-934).

## 0.96.6

### Patch Changes

- 310bb9f: The daemon's `/mcp` keep-alive now follows `WERKMEISTER_DAEMON_HEARTBEAT_MS` (default 60 s, as `/api/tool`) instead of the MCP SDK's own 15 s default, so an SDK update can't drop it and a tool call that is quiet for more than 5 minutes still stays under undici's body timeout (SW-722). Calls never failed this way today; no session needs to reconnect.
- fabb312: A service's `depends_on` on another checked-out service now starts that dependency (SW-942). A workspace service's dependency is rendered as a workspace container, with its env file and secrets, so `werkmeister feature up` starts it, and so does the PR gate's service start. Before, it sat behind the `on-demand` profile, and the service's test failed with `could not translate host name` until `feature up --service <dep>`. An on-demand service now keeps its on-demand dependencies, so `feature up --service <svc>` starts them too. A dependency outside the workspace's checked-out repos (k8s or baseline) is unchanged.
- a1d2a99: An `extra_services` sidecar is no longer Redis-only (SW-933). It takes `health_endpoint` (`redis`, the default and today's `redis-cli ping`; `postgres` for `pg_isready`; an HTTP path; or `""` for no healthcheck), `environment` and `extra_volumes`, and `command` is now optional. So a postgres sidecar with a password, a database and a mounted init script can be declared in the registry instead of as a second full service.
- 2d0ccc1: In an autonomous workspace, `werkmeister pr gate` (and `pr open`, which runs it) run by an agent or through the daemon (the `workspace-pr` MCP tool, the pane), anything but a person's terminal, no longer recreates a service that mounts the docker socket, the werkmeister home or a workspaces root when the branch's fragment changes its `command`, `image`, `build`, `entrypoint`, `archetype`, mounts or `environment`. The gate fails with a `start <service>` row instead, and the person runs `werkmeister pr gate` from their own terminal. Before, a changed `command:` ran as root with those mounts, past SW-854's start rules (SW-891).

  A fragment whose service `path` has a `..` segment now fails the registry merge: compose mounts `<repo>/<path>/src` read-write, so it reached another workspace.

- 62322a9: In an autonomous workspace, `werkmeister pr status` no longer pulls the source checkout and syncs the machine registry for a merged PR under `sync_on_merge: auto`. It prints the `registry sync needed` notice as `warn` does, since the agent can edit the PR file that asks for the sync; run `werkmeister registry sync` yourself (SW-892).
- 00b7c49: An autonomous workspace's `git commit` rule now takes the message on the command line only: `git commit -m`, `-qm`, `-q -m`, `--amend -m`, `--fixup` and exact `--amend --no-edit`, bare or `-C <own repo>`. `git commit -F <file>` asks, since it read any host file into a commit that the pre-approved `pr open` pushes, and `--pathspec-from-file` is denied, since its error prints the file's lines (SW-893).
- a3700f1: The edit gate's hook no longer treats your home folder as a workspace because `~/.werkmeister` is there: a session under `~` outside any workspace resolves no workspace (SW-897).
- d17b618: An interactive workspace now pre-approves the same `git commit` forms as an autonomous one (`-m`, `-qm`, `-q -m`, `--amend -m`, `--fixup`, exact `--amend --no-edit`), bare and `-C <own repo>`, and denies `--pathspec-from-file`. Before, it had only read-only git, so each stage's commit rested on auto mode's classifier, which could refuse it mid-stage. `werkmeister machine migrate` or `werkmeister workspace init` brings an existing workspace's rules up to date (SW-912).
- 90aeb7c: `overrides.telepresence: false` in `~/.werkmeister/config.yaml` keeps werkmeister from starting `telepresence` on its own (SW-920). The `/workspaces` pane, `feature status` and the `intercepts` tool show no intercepts, `feature down` leaves none, and `werkmeister infra intercept` fails with `TELEPRESENCE_DISABLED`. `infra intercept --leave` still runs, to remove an intercept left from before. Unset or `true` keeps today's behaviour.
- 1af4607: A workspace container now mounts its git worktree's admin dir (`<repo>/.git/worktrees/<name>`) read-write instead of read-only (SW-785). In a container that also mounts the main checkout (as werkmeister's own werkmeister-core does), a git command that writes the index (`git checkout -- <file>`, `git reset`) now works instead of failing with `index.lock: Read-only file system`. It takes effect once a workspace's compose.yml is regenerated.

## 0.96.5

### Patch Changes

- 28e90fe: `werkmeister pr status` in a changesets repo records, at merge, the public packages the PR's own changesets name (`release_packages:`). It marks the PR shipped only once each of those packages has a `<pkg>@*` release tag. Until then it reports `partially released: <pkg> missing`, and neither moves the issue to Done nor prompts a close-out (SW-712).
- 94be723: The published werkmeister-core package no longer ships the test fixtures `fixture_fakes` and `fixture_workspace`. The `with-fixture-workspace` wrapper writer that init uses moved to `werkmeister-core/temp_home` (SW-714).
- 8583542: `werkmeister issue start` reads a linked checkout as current when the only commits it lacks from `origin/main` are changesets "version packages" commits (CHANGELOG.md files, deleted `.changeset/*.md`, and `"version"` lines in package.json). A run no longer stops to rebuild a CLI whose code is the same. Any other missing commit still reads stale (SW-719).
- 66f289d: The `werkmeister-core/sdk` entry now exports the types its public members use, so callers can name them: `Runner`, `Deps`, `InitContext`, `CacheRegistry`, `CacheEntry`, `CacheSnapshot`, `RunResult`, `HostLookup`, `ContainerStats`, `Recommendation`, `ServiceUsage`, `ServiceEndpoint`, `Usage`, `HostSummary`, `FeatureSnapshot`, `InfraContainer`, `ForwardStatus`, `WebServerStatus`, `InterceptRow`, `DecisionSource`, `StrategyId`, `IssueSnapshot`, `QuestionKind`, `ResolvedService`, `ResolvedInfra`, `HooksSupport` and `HarnessId`, plus `stdoutRunner`, `portsPerSlot`, `defaultDeps` and `GraduationError`. Other contract fixes:

  - `infraDown`, `infraStop` and `infraRestart` resolve `true` or `false`, as `infraUp` does, instead of only logging a Docker failure.
  - `staleTokens` throws `WorkspaceError`, and `initWorkspace`'s "not inside a workspace" error is a `WorkspaceError`.
  - `syncRegistry` returns a failing step, instead of throwing, when it can't read the registry or back up a hand-written one; with no backup it leaves the hand-written registry in place.
  - `getClaudeTranscript`, `getClaudeTurnStatus` and `relayPickedUp` are typed `SessionTranscript`, `TurnStatus` and `SessionMessage[]`, and `getClaudeTurnStatus` asks the workspace's own harness.
  - `graduateNote` takes a `Note`.

- 07721e7: `werkmeister pr open`'s YAML-error hint for a PR file now quotes `skip_release: "no release entry: docs only"`, the wording the generated pr-rules use, instead of naming changesets, which a repo without them doesn't have (SW-877).
- 3245798: `werkmeister pr status` and `pr watch` compare an open PR's head with the worktree's branch. When the branch holds commits the PR doesn't (a fixup nobody force-pushed), they warn and print the push command. After merge, the PR file records the PR head as `head_sha:`. While the worktree is still on that branch with commits past it, the PR stays `merged` with a "not shipped yet" line naming `werkmeister pr new`, and its issues don't move to Done (SW-943).

## 0.96.4

### Patch Changes

- 75a6d8c: The `baseline <svc>` row of `werkmeister pr gate` / `pr open` now runs the probe the service's `health_endpoint` names, the same one `feature status` runs on a forward: an HTTP GET for a path (passing below 500), the Redis or Postgres handshake for `redis` / `postgres`, and a TCP connect for `""`. A local datastore service (e.g. `postgres`, `health_endpoint: ""`) now passes the gate instead of failing with `GET http://localhost:<port> → unreachable`, and the row's message names the probe it ran (SW-938).

## 0.96.3

### Patch Changes

- f49540b: Capacity admission no longer lets three kinds of start past the budget. A plain `feature up` beside a running on-demand service prices every `up` service it starts, not its set less what runs. A running feature costs at least what its compose reserves for its running services, so a container started with no or lower limits no longer reads as free. An admitted start is reserved in `~/.werkmeister/scheduler/starting.json` until its containers run (or for 10 minutes), so two admits before either one's containers exist can't both take the same room (SW-907).
- 3d2e1a6: A `werkmeister feature up` of a feature that already runs no longer queues it when the rest of its set doesn't fit: its containers keep running, it exits 75 with "rerun", and its session is not held. Before, the wait wrote `waiting.json` over live containers, and the capacity hook denied every docker, pnpm and node call until a grant re-upped it. The hook's "Waiting for capacity" message now says to confirm with `docker ps` and wait for the grant notice rather than stop (SW-909).
- c0fc52f: Preemption no longer stops a feature whose session shows a tool-permission prompt: that prompt is mid-turn (often for a `docker exec` into the same container), so it ranks like the turn it sits in, working in an autonomous workspace and a person's otherwise. A question or plan prompt still counts as waiting on a person (SW-910).

## 0.96.2

### Patch Changes

- 8ff10d0: SW-890: `werkmeister pr push` leases on the PR head the conflict wake saw, not on `origin/<branch>` as last fetched, so a full `git fetch` after a reviewer's commit can no longer let the force-push drop it. `pr watch` records that head as `conflict_head:` in the PR file beside `notified_conflict`, keeps it until the PR settles or the next conflict wake, and wakes again for a conflict flagged before this release (which has none). `pr push` refuses when it is missing, when origin's branch is no longer it, or when the local branch never held it (its reflog), so a commit pushed to the PR before the conflict isn't dropped by the rebase either; it records the head it pushed. Rule 5 and the conflict wake message say so; after an "origin moved" refusal the agent rebases keeping the new commits and hands the push to the person.

## 0.96.1

## 0.96.0

### Minor Changes

- 03e8bad: SW-828: the six `with-temp-home … node --test*` ask rules are now opt-in (`workspace_ask_rules: true` in `~/.werkmeister/config.yaml`), since they prompted on every core test run even in auto mode. Workspaces drop the recorded ones on their next `feature up` or `machine migrate`. New ask rules cover `docker exec * <ws>/.werkmeister/bin/with-fixture-workspace [--no-wait] --exec-runs*`, which ran with no prompt.

## 0.95.5

## 0.95.4

### Patch Changes

- bdc564c: A whole-feature `werkmeister feature up` of a feature that already runs part of its set is now priced for what it adds, so it waits, preempts or never fits like any other start instead of being admitted over the capacity budget (SW-889).
- 0c65559: A starved queue head that fits only once a person's workspace stops no longer holds every waiter behind it: later starts that fit run past it, and it holds the room again once it can fit without that person stopping (SW-903).

## 0.95.3

### Patch Changes

- 96aa738: `budget status` labels the host-load figure `host load limit N`, since it is the ceiling and not a reading, and adds `(not enforced on macOS)` there (SW-728).
- 27d4ef6: A feature with a `docker exec` running in its containers (a session's test run, not only the gate's) is busy: preemption never picks it and the idle reaper never stops it. `budget status` shows it as `run in flight`. When werkmeister does stop a workspace on its own (preempted, or idle), its session's nudge names each command the stop killed and says to rerun it (SW-856).

  `with-fixture-workspace --running` takes an optional 6th column, the running `docker exec`s, so an exercise can show a busy holder.

- ddc7d5f: The services `pr gate` and `pr open` start now share one 30-minute wait for room in the budget, keeping their queue place, instead of 10 minutes each that ended by dropping the place (SW-869).

## 0.95.2

## 0.95.1

### Patch Changes

- 54c43fa: `with-fixture-workspace --gate` takes `--pr-line '<key>: <value>'` (repeatable), written into the seeded PR file as is, so a test can seed an unquoted value that `--pr-field` would quote, e.g. `--pr-line 'skip_release: no changeset: test-only'`, which the gate refuses with "Quote values that contain a colon". The keys are `--pr-field`'s but `status` (`--pr-field status=` already writes that line as is); one line, and it needs `--gate` (exit 2 otherwise). In-process fixtures take `prLines` (SW-851). Rerun `werkmeister workspace init` to regenerate the script's usage line.

## 0.95.0

### Minor Changes

- 8ce9825: SW-717: `werkmeister pr push [repo]` force-pushes an open PR's rebased branch with `--force-with-lease` on `origin/<branch>`, so a session finishes rule 5's conflict fix without the person. It refuses anything but the workspace's own checked-out branch, a dirty tree, a merge from the base, or a lease origin no longer matches. ICM workspaces pre-approve it; rule 5 and the conflict wake message name it. SDK: `pushPrs`.
- 6b0433e: SW-795: `werkmeister workspace abandon "<reason>"` (and the `close-out` MCP tool with `abandon`) now moves a Jira issue to Done instead of leaving it In Progress, so an abandoned ticket leaves the queue. The comment reads `Abandoned, not shipped: <reason>` and names the branch that holds `postmortem.md`. `--keep-open` (MCP `keep_open`) puts the issue back as To Do instead, for work parked to retry later. Set `issue_statuses.abandoned: null` to keep the old comment-only behaviour.

### Patch Changes

- 51e1348: SW-733: `werkmeister pr gate` fails a branch that holds a merge commit from its base, naming the rebase to run instead, since a rebase merge queue replays only non-merge commits.
- 1c5abaf: SW-827: the generated `issues-report.md` and the postmortem skill tell a run to cite its own files by the workspace record branch plus path (or a permalink), never by the workspace folder, which close-out removes.
- 2eca2ca: SW-874: `workspace init` warns when `work_type` names no template (e.g. `bug`), naming the valid keys, instead of silently using the feature stages.
- 22e16b2: SW-878: an issue fetched from Jira REST now reads as Markdown, not Jira wiki markup, in `.werkmeister/issue.md` and `werkmeister issue view`: `{{code}}` becomes backticks, `\-` escapes are dropped, smart links become Markdown links named by their issue key, and headings, lists, bold and `{code}` blocks are converted.
- 4367479: SW-886: `workspace create` counts a service named in a nested Markdown list item, which it used to drop as an indented log line.

## 0.94.4

### Patch Changes

- 2a8f495: `with-temp-home` takes `--cwd <dir>` (after `--no-wait`) and runs its command there, whatever the shell's cwd; in the werkmeister container the same worktree maps to `/app`. The test commands in `werkmeister-context.md` and their allow rules now pass `--cwd <ws>/<repo>`, so they work from the workspace root too, still with no `cd` (SW-652). Rerun `werkmeister workspace init` to regenerate the file; `werkmeister machine migrate` refreshes the rules and the wrapper.
- 47cd1d8: Tests only: `up_exit.test.ts` drops an inherited `WERKMEISTER_ROOT`, and the `waitForSetupLoad` tests restore `WERKMEISTER_NO_WAIT` (SW-671).
- eb7da8b: `werkmeister internal wait-load` decides exit 75 from the wait's structured result (`spent`, `note`), not by parsing its note (SW-716).
- a0625a5: `with-fixture-workspace --stale-compose` (with `--fragment-change`) inits the workspace before the branch's fragment lands, so `pr gate` starts the service from `compose.gate.yml`; in-process fixtures get `staleCompose` and `applyFragmentChange()` (SW-817).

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

- 15e1b2a: `generate-certs.sh` now pins its own locale (`LC_ALL=C`; every value it handles is an ASCII hostname), so the certificate step of `machine setup` no longer depends on the caller's locale. When the script fails, it prints the line that failed and its exit code, and setup's step points at that line instead of reporting only the exit code (SW-642).
- a962638: `machine setup` no longer installs the ponytail plugin on every machine. Like superpowers, it is now an optional plugin, and the wizard asks about each optional plugin separately. A machine that already has ponytail keeps it, setup keeps it current, and `machine setup --check` does not report it either way (SW-643).

## 0.93.11

### Patch Changes

- d645d1a: SW-842: `workspace_ask_rules: false` in `~/.werkmeister/config.yaml` turns off the six `node --test` `permissions.ask` rules every workspace's `.claude/settings.json` gets. The `--exec-runs` asks always stay, and the default keeps all of them. With it off, the next `workspace init`, `feature up`, `feature up --service` or `machine migrate` removes the `node --test` asks werkmeister wrote, keeps any added by hand, and writes none back. Only the YAML boolean `false` turns them off, and `machine setup` / `machine config` keep the key. See docs/configuration.md § workspace_ask_rules.

## 0.93.10

## 0.93.9

### Patch Changes

- c547067: Before a run files a bug about a generated file (`.claude/settings.json`, `.werkmeister/*`, `compose.yml`, `.env`) that changed outside its own edits, the review step of every ICM code stage and the issues guide's "Bugs: new or existing?" tell it to compare the file with its record (`claude-permissions.json`), compare its mtime with the session's own activity, and ask the person through the question tool whether they edited it (SW-844).
- e11eb24: The ICM fix and implement stages now run the repo's format command where the service's tests run (its container when its validate text says so), and its registered lint command there before `werkmeister pr gate --tests`, so a one-file fast route no longer leaves a format error for the gate's lint row (SW-846).

## 0.93.8

## 0.93.7

## 0.93.6

### Patch Changes

- 6c653a4: SW-576: a CLI built from an uncommitted tree no longer prints the stale-build notice after an amend that commits exactly that tree. The build stamp also records the dirty tree's id (made in a temp index and object dir: the workspace container mounts the worktree's index read-only, and the build writes nothing to the shared git store), and the notice is silent when HEAD's tree has that id, so `bins.test.ts` stops failing after such an amend.
- 44c12ab: SW-809: `with-fixture-workspace --queue <feature>:<waitedMin>[:<service>,...]` (and `withFixtureWorkspace({ queue })`) seeds a waiter's workspace, compose.yml, lease and `waiting.json`, not only its name, so a starved, whole-feature or service queue head runs through the built CLI. `--queue` now repeats; a bare name still seeds only the name.
- 1e7cf60: SW-835: `werkmeister feature up --service <name>` refreshes the workspace's Claude settings first, as the whole `feature up` already does. A workspace whose `.claude/settings.json` lost rules werkmeister recorded in `.werkmeister/claude-permissions.json` (for example an `ask` block deleted by hand) gets them back on its next `up --service`, and the repaired files are committed on the record branch. It refreshes only the workspace the command runs from, and never inside the feature's own container.

## 0.93.5

## 0.93.4

### Patch Changes

- bf11837: PR rules (SW-661): rule 3's background-job recipe now covers `pr gate` and `pr gate --tests` too (`werkmeister pr gate --tests > <workspace>/.werkmeister/gate-run.log 2>&1`, kept on the record branch with the other `gate-*.log`), and the ICM stage contracts and `pr` help point to it instead of saying "detached", so a full gate no longer gets cut off by a 10-minute foreground tool call.
- c3f8ad3: `pr gate` (SW-724): the fragment and lockfile base lookups, and `--tests`' diff, share one `git merge-base` per gate run instead of running it once each.
- 8c6679c: `pr gate` / `pr open` (SW-734): a service the PR file's `skip_tests` names is no longer started, from `compose.gate.yml` or as the lint/release container, so the gate no longer waits for capacity for it or its install. The lint/release container is another repo service when one exists. The capacity-wait line now says that stopping the command ends the wait, and that the gate starts no `skip_tests` service.
- acd29ef: `pr gate` / `pr open` (SW-739): a test row killed with exit 137 under host load is run once more, after the host-load wait `with-temp-home` uses, and its row says it was retried. It fails only if the retry fails too.
- c0adef6: `pr gate` / `pr open` (SW-744): a test row whose only error is vitest's worker RPC timeout (`Timeout calling "onTaskUpdate"`, a worker blocked past vitest's fixed 60 s under host load) is run once more after the host-load wait, like an exit 137, and its row says it was retried. A real failure beside it (a failed test, a type error) still fails with no retry. The CLI's own tests start the bundled CLI and scripts asynchronously, so they no longer block a worker that long.

## 0.93.3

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

## 0.93.0

### Minor Changes

- b649d26: SW-807: an icm workspace pre-approves the exact `werkmeister issue start` and `issue view` (its own issue) for the whole run, interactive or autonomous. Each stage contract lists its pre-approved commands under `## Pre-approved` and says to edit files with Read, Edit and Write, not a `python3` heredoc.

### Patch Changes

- dcd78ab: SW-807: the two `with-temp-home env WERKMEISTER_ROOT=* node --test` ask rules are written as `… node --test*`. With the old `:*` suffix Claude Code read the other `*` literally, warned at every workspace session start, and never asked. Run `werkmeister machine migrate` (or `workspace init`) to rewrite open workspaces.

## 0.92.2

### Patch Changes

- 77dee8e: SW-808: `werkmeister pr gate` and `pr open` no longer treat a test row as covered when the branch changes that service's container settings. The service starts from `compose.gate.yml` and runs its own row there, so the new settings are tested, whether its cover was declared with `test_covered_by` or detected from `--filter`s.

## 0.92.1

### Patch Changes

- 3fe0672: A repo's `.werkmeister/services.yaml` can list the project's tracker components under `repo.components` (name → what it covers). The fragment schema accepts the key and `registry sync` copies it to `repos.<repo>.components`; no command reads it yet.

## 0.92.0

### Minor Changes

- 06090ba: SW-574: `werkmeister pr gate` and `pr open` no longer start a service's container for a test row another row in the same gate already runs. A service is covered when its registry entry sets `test_covered_by: <service>`, or when its command matches the other row's except for a strict subset of its `--filter`s. The covered row reads `covered by <service>` and passes or fails with that row.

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

## 0.91.2

## 0.91.1

### Patch Changes

- eb91a57: SW-754: the hidden `__parse` test hook takes `--batch '<json argv sets>'` and parses every set in one process, one JSON line per set, each on a fresh commander program. `spellings.test.ts` runs its table through one batch instead of one CLI start per spelling: about 24 → 6 CPU-s for the file. `__parse <argv…>` is unchanged.

## 0.91.0

## 0.90.6

### Patch Changes

- fa318f9: Faster starts and prompt exits. `dockerode` (about 300 modules, ~0.2 s of CPU) loads on the first Docker call instead of at start, so a command that never reaches the Engine no longer pays for it. A command that is not installed (a missing `gh`, say) no longer holds the process open for its whole timeout after failing. The MCP proxy exits when its client closes stdin, instead of waiting two seconds to be signalled.

## 0.90.5

### Patch Changes

- c1088f8: The fixture's fake `gh` and `docker` (`with-fixture-workspace`, `withFixtureWorkspace`, `withFakeGh`) are POSIX shell scripts that read their world from plain files, not Node scripts reading `world.json`. A call took ~100 ms to start Node; a fixture flow makes dozens, so the fixture-workspace tests run up to 2x faster. Their output, exit codes and call logs are unchanged.

## 0.90.4

### Patch Changes

- 3edd522: The werkmeister repo's own workspaces get `apps/werkmeister-mcp/scripts/host-daemon.mjs`, named in the `werkmeister-core` validate text: it runs the branch's bundled daemon and CLI on the host, on a temp HOME and a free port (never 3002), with `node_modules` linked to the installed werkmeister's, so a daemon-auth or networking change can be called from a container via `host.docker.internal`.

  The daemon on its loopback bind (`HOST` unset, `127.0.0.1`, `localhost` or `::1`) now accepts a container's `Host: host.docker.internal` header, so a call from a container reaches the token check (401 or 200) instead of the MCP SDK's 403. Browsers are still refused by the Origin check.

- b863c44: The werkmeister repo's install container puts `lsof` in the per-feature tools volume, and the `werkmeister-core` test row no longer installs it with `apt-get`, so the pre-approved test command a workspace's allow rules carry runs no package install on the host.
- 6876b27: `werkmeister-context.md` § How to validate lists a row for every service in the workspace's repos, not only the workspace's own services, since the PR gate tests each service a change reaches. A workspace that runs only `docs-site` now sees `werkmeister-core`'s test command and validate text too.
- d845e3b: `werkmeister-context.md` § How to validate and the ICM reproduce and exercise contracts name the one-off probe form: a `node --test` file run as `.werkmeister/bin/with-temp-home --no-wait node --test <file>`, in the service's container when the host has no node_modules. The workspace's ask rules cover that form (with and without `--no-wait`), so Claude Code asks once instead of the auto-mode classifier denying it; it is still never pre-approved.

## 0.90.3

### Patch Changes

- 4941f67: `with-fixture-workspace` takes `--running <file>` and `--queue <feature>[,<feature>]...`, so a capacity wait runs through the built CLI. Each `--running` line (`feature<TAB>workspace<TAB>startedAt<TAB>memoryBytes<TAB>nanoCpus`) is a container the fixture's fake `docker ps -q` / `docker inspect` show the scheduler as running; the workspace is a folder name created empty in the fixture, so the holder is a person's and never preempted. `--queue` seeds `scheduler/queue.json`. With `--config` `budget: { cpus: 6 }` and a 6-CPU holder, `feature up` exits 75 naming the holder, and `budget status` lists it under Running. `withFixtureWorkspace` takes the same as `containers` and `queue`.
- b61338b: `with-fixture-workspace` and `withFixtureWorkspace` point the dead daemon address (`WERKMEISTER_HOST`) at a port just bound and closed, instead of `127.0.0.1:1`, which fetch rejects as a "bad port" (a TypeError with no `cause.code`) before connecting. A fixture run now sees a refused connection (`ECONNREFUSED`), as with a real stopped daemon, so the refused, restart and fallback paths can be exercised through the fixture.

## 0.90.2

### Patch Changes

- 02a458a: A local-only Caddy host (a service with no `remote_upstream`, such as docs-site) no longer silently serves the first running feature to a request that selects nothing it serves (SW-704). With no `X-Feature` header or cookie it still serves the first feature by name, now marked by an `X-Werkmeister-Served-By: <name> (fallback: no feature selected)` response header. A header or cookie naming no feature that serves the host gets a 404 pointing at `/__werkmeister`. Every feature-routed response names its feature in `X-Werkmeister-Served-By`. Hosts with a `remote_upstream` still default to the tunnel.

## 0.90.1

## 0.90.0

## 0.89.3

### Patch Changes

- 857fbb4: `werkmeister pr gate` and `pr open` no longer test every service when the diff touches `pnpm-lock.yaml`. The gate compares the worktree's lockfile with the one at the diff's base and touches only the services at the `importers:` entries that differ, mapped through `path_mappings` like a file under that importer. The `tests` row says so (`lockfile: pnpm-lock.yaml changes importers <path> → <svc>`). A change to the root importer `.`, to an importer no mapping covers, to an existing `packages:`/`snapshots:` entry, or to a top-level setting (`overrides`, `settings`, …) still tests every service, and so does a lockfile with no copy on the base.

  `with-fixture-workspace` takes `--change-base <file>` and `--change-branch <file>` (with `--change`), which give the changed file real text on main and on the branch, e.g. two lockfile copies.

## 0.89.2

### Patch Changes

- f2a027e: A grant, admission or other daemon call that runs longer than 5 minutes no longer fails with `DAEMON_TIMEOUT` while the daemon is still running it (SW-700). The CLI's `fetch` stops waiting for response headers, or for a silent body, after 300 s, whatever timeout the caller passes. The daemon's `POST /api/tool` now sends headers at once to a client that sends `x-werkmeister-stream: 1`, writes a space every minute, and puts the status in the JSON body. A call that outlasts its own timeout (15 minutes for a grant or admission) is still `DAEMON_TIMEOUT`. Older clients, including an older VS Code extension, still get status codes, and a CLI talking to a daemon that has not restarted yet still works.
- fedb19b: The ICM bug-fix exercise stage (after the review's fixes) and the feature and refactor implement stages (after a fix to the post-exercise review) rerun `werkmeister pr gate --tests` instead of one service's test command. These edits come after the gate's run, and the gate retests every service the diff touches, so a docs fix no longer skips docs-site's tests and fails the first `pr open`.
- 5e724a6: The ICM research and reproduce stages say that when a change adds or widens an input to a pre-approved command (an allow rule, or a wrapper one covers), the decision defaults to an allowlist of accepted values and lists what each can reach (files, env vars, network addresses, processes); a blocklist needs a stated reason.
- b811b93: `werkmeister-context.md` § Test commands prints each running service's `docker exec` test line with the repo's `lint:` appended (`… sh -c '<test> && <lint>'`), as the host test line already does. An implement stage that runs its tests in the container now catches a `docs:check` or format failure there, not first at `werkmeister pr gate`. The lint-tailed line is not pre-approved, since a service container can hold the Docker socket and the real `~/.werkmeister`: Claude Code asks before each run.
- 69877d8: Every ICM stage that exercises a change says that a filter, workaround or special case the exercise needs before the change passes is a finding: a `FAIL` row in `exercise.md` until the code is fixed, or until the row says why it reflects real use rather than a defect.
- 62dca50: The ICM research and reproduce stages name, before a recommended answer or proposed fix is written, how each acceptance criterion's stated verification runs on that design (which command, which platform or container), and turn a criterion whose verification cannot reach the design into an open question.

## 0.89.1

### Patch Changes

- 12dac70: `pr gate` and `pr open` check free memory before they start a container (SW-620). Under `budget.free_memory` percent available (default 15; `0` turns it off) they read `retry later (low memory)` and exit 75 without starting anything, since Claude Code stops an idle background gate when the Mac runs low. `.werkmeister/bin/with-temp-home`'s 90 s wait, and a setup start's, now wait on free memory as well as host load, on macOS too, where memory is read from `kern.memorystatus_level`. A gate whose setup start fails with `HOST_LOAD` is now a retry (exit 75), not a failure.

## 0.89.0

### Minor Changes

- 93442fd: Publish `werkmeister-core` to npm. Its `werkmeister-core/sdk` entry point is the public SDK and follows semver; every other entry point is internal. Versions stay in lockstep with the CLI.

### Patch Changes

- cd975f1: The CLI now waits out the daemon's own restart instead of falling back to in-process scheduling (SW-614). The daemon restarts itself whenever its build changes, and during that gap a call was refused or reset. The CLI now retries for up to 15 s; after one wait gives up, later calls in that process try once. When it does fall back, the warning names the cause: `nothing is listening, the daemon is not running`, `the daemon reset the connection while exiting or restarting`, or `the port is held by something that is not the werkmeister daemon`. A call the daemon accepted but answered late now fails with `DAEMON_TIMEOUT` and is no longer run a second time in the CLI. `werkmeister machine setup --check` now reports a daemon that doesn't answer: on macOS `installed, but nothing answers at <url>: the daemon is not running`, and elsewhere `not on macOS and nothing answers at <url>`.
- 2b4c92b: Caddy now routes a local host by the `X-Feature` request header as well as the `X-Feature` cookie, as `werkmeister-context.md` says. Before, a request with only the header (`curl -H "X-Feature: <feature>"`) reached another workspace's container. When the header and the cookie name different features, the header wins. Run `werkmeister infra proxy-reload` after upgrading to apply it.

## 0.88.2

### Patch Changes

- 3231178: werkmeister-core has a public, fully documented entry point, `werkmeister-core/sdk`, and the Workspaces pane now loads only that. A pane running against a werkmeister older than this release shows `werkmeister-core at <dir> has no ./sdk export; upgrade werkmeister`.

## 0.88.1

### Patch Changes

- 43117b6: A workspace no longer reads "Done" while its turn left a background command running or a capacity wait queued (SW-681). The badge (pane card, VS Code, MCP `status`, check-in) reads Working, and the activity reads `Running in background: pr open` or `Queued for capacity (position N)`. A background shell now ends when Claude Code reports that task's exit, not at the next turn, so a person's or a check-in courier's message no longer clears it.

## 0.88.0

### Minor Changes

- 77b4b48: SW-675, SW-668: a wave of workspaces on a small budget no longer deadlocks on the capacity queue, and capacity waits no longer stop for a person.

  - Backfill: a start that fits goes ahead of a queue head that doesn't. It stops passing once the head is a gate's start or has waited 5 minutes. Gate starts queue ahead of plain `feature up`s.
  - In an autonomous workspace, a `--service` or gate start that has to wait while its feature already runs containers stops them first. Nothing is held while it waits, and it starts them again with the new service. Two gates each holding werkmeister-core no longer wait on each other.
  - A plain `feature up` at the head of the queue may stop idle or waiting-on-a-person features after 5 minutes (`budget.preempt: false` still turns all preemption off).
  - The idle reaper stops a feature whose session has waited on a person's answer for `overrides.idle_stop_minutes`, but only while another feature waits for capacity.
  - Exit 75 means "no capacity yet, rerun": a queued `feature up` (it was 0), a `--service` start that waited 10 minutes (it was 1), and `pr gate` / `pr open` when every failure was a capacity wait (gate reads `retry later (no capacity)`). Scripts that treat any non-zero exit as failure now see a queued `feature up` as one. Each message lists who holds the budget, the head it waits behind, and whether a person is needed.
  - `budget status` lists each running feature's CPUs, memory, session state and running gate, and each waiter's need and wait, in admission order. `--json` adds `running` and `waiters`.

### Patch Changes

- 581a6ed: `with-fixture-workspace --config <file>` adds a YAML file's `budget` section (e.g. `budget.host_load`) to the fixture's config.yaml, so a fixture run can exercise budget and load paths; any other key is refused (SW-670).
- d77b887: `with-fixture-workspace --gate --fragment-change <file>` commits a registry-fragment-only diff, so a fixture `pr gate` shows the `fragment: .werkmeister/services.yaml changes <svc>` row and runs only that service; `--change <path>` names the file `--gate` changes instead of the fixture's default lib file (SW-664).
- dc4c929: `with-fixture-workspace --slots-full` (and `withFixtureWorkspace(fn, { slotsFull: true })`) leases every fixture slot to other features before the werkmeister args run, so a no-slot path such as `workspace init --no-build` runs through the built CLI (SW-634).

## 0.87.3

### Patch Changes

- e370bb4: The npm package is smaller: the CLI, the MCP server and the dashboard now share one copy of their common code instead of each carrying its own. The install's `dist/` drops from about 12 MB to about 7 MB and the download from 4.4 MB to 2.3 MB. Nothing changes in how any command runs.

## 0.87.2

### Patch Changes

- 8a90281: SW-629: a start whose CPUs or memory alone are more than the whole scheduler budget fails at once with `NEVER_FITS`, naming the cost and the budget of the first resource over (`cost 5.0 CPUs > budget 4`) and the fix (raise the engine's CPUs or memory, or `budget.cpus` / `budget.memory` in `~/.werkmeister/config.yaml`, or start fewer services). Before, `feature up` queued it for good and the gate's service starts waited 10 minutes and failed `NO_CAPACITY`, though no preemption could ever make room.
- aa2e36e: SW-649: an autonomous workspace pre-approves the exact frozen install each of its repos' root lockfiles pins (pnpm, npm, yarn v1, yarn berry with `.yarnrc.yml`, uv) instead of always the fixed npm and pnpm pair. The lockfiles are read from the repo's checkout under `repos_root`, not the workspace's worktree, so a lockfile an agent writes grants nothing. A repo with none of these lockfiles gets no install rule.
- 238b387: SW-660: a workspace's allow rules now cover the test command exactly as werkmeister-context.md prints it, the repo's appended lint included. A test command of more than one command (an `&&` chain, a `{ …; }` group, `||`, `;`, a pipe) is printed and allowed as one exact `with-temp-home sh -c '…'` line, so every part runs under the temp HOME and the `{ …; }` rows are no longer a shell syntax error; the bare per-segment rules for the wrapped form are gone. One simple command keeps its `with-temp-home <cmd>:*` rule. `validate:` text still gets no rule. Existing workspaces pick the rules up on refresh or `werkmeister machine migrate`, and the headless wake passes the same list.
- dc871e3: `werkmeister pr gate` and `pr open` now fetch `origin/<base>` before the tests. If a branch that isn't pushed yet is behind it, a `base` row fails and names how many commits behind it is and the `git -C <repo> rebase origin/<base>` to run. No lint or test row runs, and nothing is pushed, so a PR no longer opens conflicting after the gate ran on a stale base. A branch that's already pushed passes with a note pointing at `pr watch` and rule 5's force-with-lease hand-off. The ICM propose stage and `_shared/pr-rules.md` say to rebase before the first push. `with-fixture-workspace --behind` seeds a branch behind `origin/main`.

## 0.87.1

### Patch Changes

- a17418b: SW-631: the daemon refuses a request with no token on every bind, loopback included. Before, a daemon bound to 127.0.0.1 gave machine scope to any request without an `Authorization` header. On OrbStack a container's request to `host.docker.internal` reaches a loopback bind from 127.0.0.1, so any feature container could run any tool on every workspace. The launchd daemon binds 0.0.0.0 and already required the token. The CLI, the plugin's `werkmeister internal mcp`, devcontainers, OpenCode and Codex already send one; a harness registered by hand without a token (Cursor, Copilot, a global `codex mcp add`) must now send the workspace's `.werkmeister/token`.

## 0.87.0

### Minor Changes

- 6f567fb: The workspaces dashboard now ships in the npm package. `werkmeister infra connect` starts it on port 3001 and `werkmeister internal dashboard` runs it in the foreground on an `npm i -g` install, where both previously needed a checkout. The browser form (`werkmeister workspace new --browser-form`) and the Claude Desktop MCP App pages ship too, so a package install no longer falls back to text for them.

### Patch Changes

- ad48946: SW-570: a stage gate at `status: proposed` (a PR file at `status: draft`) is a Needs you item only once the agent has handed it over. While the session is busy, has a background shell running (`Running tests`, or `Running a background shell`), waits on capacity (`Waiting for capacity · position N` once its turn ends) or has containers starting, the /workspaces card, the VS Code tree and check-in show that activity and no Needs you dot. In an autonomous workspace a draft gate never needs the person. A background shell counts until the session's next turn ends, or for 30 minutes.

## 0.86.4

### Patch Changes

- 894957f: SW-630: `feature up`, `feature up --service` and the gate's container starts wait up to 90 s on `budget.host_load` before compose starts a setup service (the install), and say so. If load is still over the limit after that, they fail with `HOST_LOAD` and the load in the message, instead of a 20-minute compose timeout and an install that ends with exit 137. They don't wait on macOS (SW-556: its load average is no signal), when `WERKMEISTER_NO_WAIT=1` is set, or when the gate starts a service `--no-deps` because its install is current.

## 0.86.3

### Patch Changes

- dd1c412: The ICM bug-fix exercise stage collects each manual row's result before the review step, so the review's rerun of `exercise.md` cannot drop a recorded `MANUAL: not run` line.
- 7162800: The ICM research stage checks a recommended answer that rests on an external API, permission or platform behaviour live and read-only before it goes into `decisions.md`; when it cannot, the option text itself says `unverified`, so the person is asked with the word in front of them.
- 5d768ab: The ICM exercise step stops before any browser check when `werkmeister feature up` warns that a routed hostname does not resolve, and asks the person to run `werkmeister machine setup`. It never bypasses a certificate warning; a published-port fallback is recorded in `exercise.md` as a deviation only when the person says to skip setup.
- c06f99d: The ICM exercise stages require each manual-row question to state the URL to open, how to reach this workspace's copy (the `X-Feature` cookie or selector for a routed hostname, or the container's published port), and the visible before → after that means PASS, so the person is not left asking what to look for or checking another workspace's build.
- 44922a4: The ICM build stages (feature implement, bug-fix fix, refactor implement) start by fetching the base and listing the commits on it that touch the files `spec.md`, `repro.md` or `scope.md` changes, plus the status of any ticket a decided question names. A new commit or ticket change that bears on a decision stops the stage for the person before code is written.
- 5030975: The ICM plan stages (feature spec, bug-fix reproduce, refactor scope) say code changes stay uncommitted until the propose stage, so a spec plans the work and its checks, not commits. A grouped PR's contracts say the implement stage makes the per-ticket commits.

## 0.86.2

### Patch Changes

- 953b819: The install setup container puts Claude Code 2.1.316 (CI's pin) in the `tools` volume, so the plugin's `gen-types`, `claude plugin validate` and `claude plugin test` run in the cli and werkmeister-core containers.

## 0.86.1

### Patch Changes

- e8f00dd: `werkmeister pr gate` and `pr open` no longer test every service when the diff touches the repo's own `.werkmeister/services.yaml`. The gate compares the branch's rendered fragment with the one on its base (both through the same registry merge) and touches only the services whose entries differ, so a changed `test:` runs that one service. The `tests` row says so (`fragment: .werkmeister/services.yaml changes <svc>`). A `repo:` key change, or a change to one of the repo's own `setup_services`, still tests every service, and so does a `path_mappings` / `no_service_paths` change that maps a file of the diff differently.
- 7c45de0: `werkmeister infra connect --k8s` help names the shipped compose file by its repo path, `apps/cli/infra/compose/shared-infra.yml`.
- ae543b5: `werkmeister pr gate` and `pr open` run the release check (`release_check`, e.g. `changeset status`) before lint and the test commands. A missing changeset fails the release row in seconds and the tests are not run. A running container gets its setup one-shot re-run first. With nothing running, the check uses the first container the tests would start, so a passing gate starts no extra container, unless that service starts from the branch's own settings (`compose.gate.yml`).

## 0.86.0

### Minor Changes

- c8c721b: A repo can declare `format:` in its `.werkmeister/services.yaml` `repo:` block, e.g. `pnpm exec biome check --write {files}`, `uv run ruff format {files}` or `./gradlew spotlessApply`. `werkmeister-context.md` lists it under "Repo commands", with `release_check` for a `ship: tag` repo. The ICM contracts and the generated `w9r-pr` skill no longer name biome, pnpm or changesets as a managed repo's commands. A repo with no `format:` gets no format step; the gate's `lint` still checks formatting.

## 0.85.7

### Patch Changes

- 9f80deb: Help text and package descriptions no longer cite internal tracker keys (`feature up --service`, `pr`, `migrate`, `tokens`, the github-ingest description), and `feature test` help names only `WERKMEISTER_FEATURE`.
- 841867c: The feature research stage contract now says to check a decision's facts about an external tool (a CLI command or flag, a plugin API, an event name) against the installed tool, not only its docs, and to mark a docs-only fact `unverified: docs only`.

## 0.85.6

### Patch Changes

- ee7e229: `.werkmeister/bin/with-fixture-workspace` now works inside a werkmeister container (`docker exec -w /app <container> <ws>/.werkmeister/bin/with-fixture-workspace …`): it runs the CLI at /app, where the container's node_modules is, instead of the host-path copy that failed `ERR_MODULE_NOT_FOUND: dockerode`. From a host checkout with no node_modules it exits 2 and names that form. Rerun `werkmeister workspace init` to regenerate the script.
- 1f39deb: `with-fixture-workspace --gate --pr-field status=<value>` sets the seeded PR file's `status:` line verbatim (one line, a `# note` included), so a fixture run can check how `pr gate` reads a status form, e.g. `"status=approved  # approved via check-in 2026-11-06"`.

## 0.85.5

### Patch Changes

- bb9398d: `werkmeister workspace abandon --help` has its own text, separate from `workspace close`. Help and error messages that pointed at Users guide sections now name the new Concepts, CLI reference, Configuration and Registry fragments pages.

## 0.85.4

### Patch Changes

- a3e62c4: The implement-side stage contracts (02_fix, 03_implement, refactor 02_implement) now tell the agent, in a repo that uses biome, to run `pnpm exec biome check --write <the files you touched>` before the tests and the commit, so formatting lands in the ticket's own commit (SW-547).

## 0.85.3

### Patch Changes

- 5fd29d0: A crashed session's record now expires (SW-559). After 24 hours with no hook event, a busy record with no pending ask is dropped and its file deleted, so status sweeps stop running the `ps` + `lsof` probe for it and the card stops showing "The session stopped with work unfinished". Idle records and pending questions or permission prompts are kept. Check-in's first run no longer picks a workspace only because a crash loop or notice made it read Needs you. It now picks workspaces with a question, permission, plan or gate waiting, or where Claude spoke last.
- ee0403b: A workspace card no longer reads "Queued for CPU" while only one of its service starts waits for capacity (SW-569). The session keeps working during that wait, so the card shows what it is doing: Running tests, Running Bash, Thinking or Needs you. "Queued for CPU" is now kept for a whole-feature queue, where the session itself is held.
- 531e140: SW-551: when `workspace init` (or `workspace new`) can't get a feature slot, it no longer reports plain success. It warns that the container step did not run and gives the next step: free a slot with `werkmeister feature down <feature>`, then rerun `werkmeister workspace init`. It also writes that notice to `.werkmeister/werkmeister-context.md`, so the agent sees it there too, and the next successful init replaces it with the container recipe. The MCP `init-workspace` tool result now includes `containers`.

## 0.85.2

### Patch Changes

- 2628f5b: Autonomous workspaces no longer pre-approve commands that reach past the workspace (SW-560). They lose `docker exec <feature>-<svc>:*`: every container can reach the host daemon, so a service keeps only its exact registered test in its container. The generic package-manager `run`, `test` and `turbo` rules are gone too, since each registered test and lint segment keeps its own rule. So are the `find`, `sed`, `mkdir`, `ls`, `cat`, `grep`, `head`, `tail`, `diff`, `wc` and `test` rules, which the Glob, Grep, Read and Write tools cover. The lockfile installs are now exact commands. `git -c`, `git config`, `--config`, `--exec-path`, `--template` and `--git-dir` are denied. The threat model in `docs/context-strategies.md` lists what stays open on purpose.

## 0.85.1

### Patch Changes

- eece97b: Jira's "no REST credentials" messages now point to `docs/issue-trackers.md`, which replaces the Jira REST setup page (SW-596). The new Issue trackers page explains what `werkmeister machine setup` asks, then has a section for Jira (API token) and one for GitHub Issues (`gh auth`). In the docs sidebar, "Other harnesses" is now "Harnesses", and the users guide's prerequisites link to it.

## 0.85.0

### Minor Changes

- 5e44780: The daemon can take GitHub events by push (SW-583). A GitHub App's webhook goes to a Lambda function URL that checks the signature and queues the event in SQS. The daemon long-polls the queue and runs one `pr watch` pass for the event's repo within seconds, instead of waiting for the 10-minute schedule. It's off until `~/.werkmeister/config.yaml` has a `github_ingest:` block. Setup: docs/github-ingest.md.

## 0.84.0

### Minor Changes

- e84d3bb: SW-577: every workspace now records an explicit model, picked by tier. `--model` takes a tier (`small`, `mid`, `frontier`, `advanced_frontier`) or an explicit model; blank means `models.default_tier` (frontier). A tier resolves at create/init through `models:` in `~/.werkmeister/config.yaml`, merged over the built-ins (claude: haiku / sonnet / opus / claude-fable-5-1; opencode: the same as `anthropic/…`), and the resolved model goes to workspace.yml and `.claude/settings.json`, so changing the config affects new workspaces only. Codex has no built-ins: set `models.codex.<tier>`, or `workspace new` on a Codex workspace, and `workspace init` in one that records no model yet, fails naming the key. Run `werkmeister machine migrate` once to write the default model into existing workspaces that record none (only `model`: their rules and hooks are left as they are). `werkmeister machine config` prints the tiers; `workspace list` and the workspace card show each workspace's model.

## 0.83.5

### Patch Changes

- e3a5405: SW-543: the bug-fix and incident `01_reproduce` contract now says that when the fix belongs in shared code, call sites are listed through every helper or entry point that reaches it, not one argument shape, and the search commands used are recorded in `repro.md`. New workspaces get the text; an existing one keeps its copy.
- 5af63c1: SW-562: the ICM stages that write `exercise.md` now tell the agent to ask the person for each MANUAL row's result (pass / fail / not run) before asking for approval, and to record it; an approval that skips this keeps the rows MANUAL and the PR file says why. New workspaces get the text.
- 6347d0d: SW-564: the bug-fix and incident `01_reproduce` contract has a new step 7: when the root cause is a permission rule, step 4 lists every source of a matching rule (builders, rules derived from registered commands, rules kept in existing workspaces, a headless wake's tool lists) and the failing test probes each one. The repro file now holds steps 1–7. New workspaces get the text.
- b9dfb3f: SW-565: `pr-rules.md` rule 5 and the `workspace-pr` skill say to take the force-push lease's `<old sha>` from `git rev-parse origin/<branch>` after a fetch and paste it verbatim, never shortened or retyped, for a manual rebase with no wake message to copy from. New workspaces get the text.
- a7464d7: SW-566: the bug-fix and incident `01_reproduce` step 4 now also lists what each caller does with the result (an early return, a printed value, a stored state), so the fix's return shape is checked against every caller before the fix stage. New workspaces get the text.
- fa646c4: SW-568: `pr-rules.md` rule 3 gives the `pr open` log redirect with the absolute workspace path, so a shell cwd that drifted into a code worktree cannot write `pr-open.log` there as an untracked file. The existing `werkmeister pr` allow rule still matches. New workspaces get the text.

## 0.83.4

### Patch Changes

- 0ed217e: SW-546: a service start that does not fit the budget (the pr gate's starts, `pr open`, `feature up --service`) now stops the containers of features whose session is idle or parked on a question, oldest first, instead of waiting 10 min behind them and failing. A person's workspace counts once its session is waiting on a person. The victims are queued as preempted and come back when room frees; the output names each one and why. `budget.preempt: false` turns it off.

## 0.83.3

### Patch Changes

- 421173b: SW-552: a `start <svc>` row the pr gate failed on capacity no longer fails the gate when the gate's later on-demand start of the same service succeeds in the same run; the row reads `started on the second attempt` with the first error. The capacity message has named the workspaces holding the room since SW-540.
- 7f0c186: SW-554: a compose regeneration (`feature up`, the pr gate's `startService`, `workspace init`, the gate's compose.gate.yml) run inside a container now refuses with `INSIDE_CONTAINER` instead of writing the container's `/app` paths into the host-read file, which made the install run an empty script and exit 0. Docker's `/.dockerenv` is the test, so unsetting `WERKMEISTER_FEATURE` no longer gets past it; a relocated `WERKMEISTER_CONFIG_FILE` (every test and fixture) still writes.
- a690187: SW-556: `werkmeister internal wait-load`, the host-load wait `with-temp-home` runs before its command, returns at once on macOS: the macOS load average counts idle daemons (450-550 on a quiet host) and never the Linux VM that runs the tests, so the wrapper waited, or refused with exit 75, while the VM idled. On Linux the 90 s wait is unchanged. `waitForHostLoad` and its unused budget parameters are folded into `waitForHostLoadNow`.
- 4f00d68: SW-563: when a changed file under no `path_mappings` or `no_service_paths` entry makes the pr gate test every service, the passing `tests` row now names it (`every service: no path_mappings or no_service_paths entry for <file>`), so the folder gets mapped instead of starting every container again. The werkmeister repo's own fragment maps `scripts/`, `bin/` and the root licence files to no service (the lint row already runs their checks), and `werkmeister-dashboard`'s `test:` now runs werkmeister-ui's tests too.
- b6eea34: SW-567: the CLI's bins and spellings tests and the MCP proxy test survive a loaded host. Every spawn of the built CLI is async with 180 s of headroom (one starved start took 90-97 s against 60 s), the proxy test's request timeout is explicit instead of the SDK's 60 s default, and a spellings spawn is killed 10 s before the test timeout, so a case can no longer outlive its timeout and write a duplicate snapshot entry that dirtied the worktree.

## 0.83.2

### Patch Changes

- 6716602: SW-545: while a session's own service start waits for capacity (the pr gate's starts, `feature up --service`), the hook no longer blocks the person's prompts or the session's tool calls. The prompt goes through with context naming the queue position, the services and how to stop the wait. A whole-feature queue still holds the session as before.

## 0.83.1

### Patch Changes

- 64e8faa: SW-521: autonomous workspaces no longer pre-approve `node`, `npx`, `pnpm exec` or `python3`, which ran any file (one the agent just wrote included) with the real HOME, and they deny `node` and `python3` outright, so a registered test chain's bare `node --test` segment can't run an arbitrary file either. Headless runs test through the registered `with-temp-home <test command>` and container forms. `werkmeister machine migrate` now refreshes a workspace whose settings still hold a rule werkmeister no longer generates, so existing autonomous workspaces drop the old rules.
- 0c6d2a3: SW-522: the threat model for pre-approved test and CLI rules is written down in `docs/context-strategies.md` and in the generated `werkmeister-context.md`: registered test commands and the workspace's own built CLI may run agent-written code with the real HOME, env, network, docker and gh; the temp HOME is not a sandbox. A test holds the generated rules to it.

## 0.83.0

### Minor Changes

- 6255c49: SW-487: one workspace state model in werkmeister-core. `WorkspaceStatus.workspaceState` gives each workspace a phase, an activity (thinking, running a tool or tests, a background agent, queued for CPU, paused, containers starting, idle, session gone) and a needs-you list. Each item has what, since, action and source: questions, permissions, plans, stage gates, a dead session, run the postmortem, close it, crash loops and system notices, plus CI failed, conflict, changes requested and merge it from `getWorkspacePRs()`. Hooks now keep one record per session (`.werkmeister/sessions/<id>.json`), so sessions and subagents can't overwrite each other's ask, and a crashed session reads as gone after 30 minutes. The /workspaces pane lists every item with its time and action, and check-in reads the same model. Run `werkmeister machine migrate` to add the new Claude Code hook events to existing workspaces.

## 0.82.3

## 0.82.2

### Patch Changes

- ac5a34c: SW-541: the pr gate's service starts no longer re-run `werkmeister-install` when it has already succeeded for the current lockfile and Node major. compose re-ran the exited install on every `up <svc>`, and after a source edit that rebuilt all seven packages at 2 CPUs before the gate's own tests built again. The gate now starts a service with `--no-deps` when every dependency is a setup service whose worktree stamp matches and whose container exited 0, and admission stops pricing that install. `feature up`, with or without `--service`, still re-runs the install, so a service started after a pull gets a fresh build. The shared turbo cache was not at fault: it restores 6 of 7 tasks on unchanged source; low counts came from edits between starts.
- ce48d70: SW-542: `pr gate` and `pr open` no longer wait on host load before lint, each test and the release check. The 1-minute load counted the gate's own install and test rows (an idle 12-core Mac read 36–60 after its own rows, and in the hundreds during a macOS stall with every container idle), so a gate on an idle host waited 1.5–5 min on load it caused. The services a gate starts are already admitted against the budget (SW-540). `--no-wait` is still accepted and does nothing; `with-temp-home`'s own 90 s wait and the host-load line on a failed row are unchanged.

## 0.82.1

## 0.82.0

## 0.81.1

### Patch Changes

- 532983f: SW-526: the generated ICM contracts' test step gives the background log pattern without a trailing `echo "exit $?"` (read the exit code from the job's completion notice) and keeps the echo for a foreground call.
- 97cb3b8: SW-527: `pr open` writes `pr open: exit <code>` as its last line, so a bare `pr open > pr-open.log` keeps the result.
- 7689f33: SW-534: the implement-stage contract (feature and refactor) reruns the code review on the delta when the exercise changes code, and appends the result to review.md.
- c04d525: SW-535: the 04_propose contract tells the agent to file each follow-up that decisions.md promises, and write its issue key there, before writing the PR file.

## 0.81.0

### Minor Changes

- 4822338: SW-509: the fixture has a GitHub project for `o/<repo>#N` refs, so a seeded issue resolves to the fake gh. `with-fixture-workspace --issue o/app#1` (or `withFixtureWorkspace(fn, { issue })`, or `issue_id` / `group:` in a `--workspace` file) shows `issue start`, `pr open`, `pr status` and `workspace close` moves (`gh issue edit` / `close` / `comment`, for the lead and each member) in `--- gh calls`. Jira keys still resolve to Jira.

### Patch Changes

- 18eafad: SW-480: PR rule 6 (merge is the person's act) now makes an exception for a PR the repo's own automation queues, such as a release bot's version PR, so agents stop telling the person it's theirs to merge.
- 315ea0c: SW-483: `workspace init` writes `.devcontainer/devcontainer.json` only on a `harness: claude` workspace. On `mcp`, `codex` and `opencode` it writes none (the generated one installs and registers Claude Code only) and removes one it generated before; a hand-written file is kept.
- 3ef569b: SW-511: the fixture's fake docker logs a gate `exec` as `exec <container> <row command>`, not the whole argv with the inlined `with-temp-home` script, so `--- docker calls` shows which lint or test command ran.
- 8f25967: SW-520: every git call werkmeister makes drops `GIT_DIR`, `GIT_WORK_TREE` and `GIT_COMMON_DIR` inherited from a calling git (a `rebase --exec` step, a hook), so `git -C <dir>` acts on `<dir>` and not on the caller's repo. This covers `run`/`runAsync`, `runCapture` and every child started with `childEnv()` (handoff commit and push included), the `with-fixture-workspace` fixture, and the stale-build check. The test runners clear the same variables, so a suite started from `rebase --exec` can no longer re-init the real repo.

## 0.80.1

### Patch Changes

- 486fae1: SW-540: the scheduler now admits on-demand service starts. Starting a service (the pr gate's starts, `feature up --service`) asks for that service's CPUs and memory, plus the install it depends on, measured against what Docker shows running. When it doesn't fit, the start waits in the queue with its position on the card ("waiting for capacity"), checks every 15 s for up to 10 min, then fails with `NO_CAPACITY` naming what holds the room. It never preempts another workspace. A queue entry whose poll stopped for 60 s is dropped. `with-temp-home` now exits 75 without running its command when host load is still over `budget.host_load` after its 90 s wait.

## 0.80.0

### Minor Changes

- 24ae868: SW-385: `harness: opencode` (checked on OpenCode 2.2.5). `workspace init --harness opencode` writes AGENTS.md, `.agents/skills`, a plugin in `.opencode/plugins/werkmeister.js` that runs the standards gate, PR guard and agent state, and `opencode.json` with the werkmeister MCP server (scoped by the workspace token) and shell deny rules for shared infra, other workspaces, global installs and `gh pr merge`. Session tools (`claude-send`, transcripts, the Workspaces pane) drive OpenCode over `opencode run` and `opencode session list` / `export`. Session-start context and auto-stop do not run on OpenCode.

## 0.79.4

### Patch Changes

- 0c8ab20: A `pr watch` wake write that fails (disk full, permissions) no longer loses a wake already held for the session: the held wake is put back and the error still surfaces. (SW-502)

## 0.79.3

### Patch Changes

- fdc8418: SW-500, SW-501, SW-515: the ICM first-stage contract and `w9r-research` now say to run `werkmeister issue start` alone, as its own Bash call, so its allow rule matches. If that call is denied anyway, the agent records the denial, stops and tells the person. When the CLI reads stale, the agent tells the person to apply the printed fix and never runs it itself. `pr-rules` rule 3 runs `werkmeister pr open > .werkmeister/pr-open.log 2>&1` alone. The autonomous run limits allow `issue start`'s status move as well as `pr open`'s. In a grouped workspace every automatic issue move now covers the issue and each `group:` member: In Progress, In Review, Done and abandon. The grouped propose contract checks each member reads Done instead of closing it by hand.
- 9e36c19: SW-510: a workspace's Claude settings no longer pre-approve `with-temp-home env WERKMEISTER_ROOT=* node --test:*` or its `--no-wait` twin, because `node --test <file>` runs any file, including one the agent just wrote. Both forms are now `ask` rules, and `machine migrate` moves them in existing workspaces. Tests run without a prompt through the registered test commands (`with-temp-home <test command>`), and the generated `werkmeister-context.md` now says so.
- 4e4fc2a: `werkmeister pr status` now marks a merged PR that sets `skip_release` as shipped (`release: none`) on the first run when its diff has no `.changeset/*.md` and the repo's `release_check` is changesets'. Before this, a test-only PR waited for a release tag until `release: none` was set by hand. A PR with a changeset still waits for its tag (SW-514). `with-fixture-workspace` gains `--pr-field <key>=<value>` to add front matter to the seeded PR file.

## 0.79.2

### Patch Changes

- b5aa231: SW-464: `with-fixture-workspace --workspace <file>` (and `withFixtureWorkspace(fn, { workspace })`) merges a YAML mapping into the fixture's workspace.yml, e.g. `group`, `work_type`, `context_strategy`. Under `context_strategy: icm`, the `--gate` preset writes its PR file, exercise.md and review.md where the icm strategy reads them, so a grouped icm fixture passes `pr gate` with no hand edits.
- 0ff080d: SW-466, SW-497, SW-467, SW-479, SW-465, SW-468: grouped ICM contracts tell the agent to regenerate a changed generated snapshot (e.g. `strategy-jit.snapshot.json`) inside each ticket's commit, and that commit order across tickets is free (the grouped 02_spec no longer fixes it). The grouped refactor 01_scope lists its steps under each ticket key. Every build stage's review brief rates a finding that can restart or write the host daemon, the real `~/.werkmeister` or another workspace as Must fix. `--group` keys are normalised by the tracker's `parseRef`, and the lead's own key is dropped (a lead-only list writes `group: []`). The `--work-type` help says it selects the ICM stages, and the `workspace init --group` help says "one PR, one commit per ticket".
- c40c1a9: `with-temp-home` waits at most 90 s for host load (was 10 min), so an agent's foreground call no longer times out before its command starts; `pr gate` keeps its 10 min budget (SW-469).
- 97b0b89: SW-473: `with-fixture-workspace --exec-runs` (and `withFixtureWorkspace(fn, { execRuns: true })`) makes the fixture's fake docker run each `docker exec` command with `sh -c` in the fixture's code repo and return its exit code, so a fixture `pr gate` passes or fails on the registry's `lint` and a service's `test:`. Without it the fake still logs each exec and answers 0. `--exec-runs` must come first, and a workspace's Claude settings get `ask` rules for it (beside the wrapper's allow rule), because it runs the registry's rows on the host; `machine migrate` adds them to existing workspaces. The fixture also blanks `GITHUB_TOKEN`.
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

- 5794317: SW-450: the pre-PR gate names the services a diff left untested (`tests: not touched, not run: …`), and a repo fragment's `repo:` block takes `path_mappings` for paths no service owns, so the werkmeister repo no longer tests all five services for a change under `apps/werkmeister-mcp`, `plugins`, `.github`, `.vscode` or `.claude`.

## 0.79.0

### Minor Changes

- e033938: SW-384: Codex sessions. A `harness: codex` workspace reads its sessions from `~/.codex/sessions`: the pane and dashboard show Working / Needs you / Done and the transcript, `claude-send` runs `codex exec [resume <id>]`, `claude-resume` and the pane's Continue / New Session open `codex`, and usage reads Codex's token counts. Machine-level asks (Jira fallback, refine) and PR reconcile stay on Claude.

### Patch Changes

- 3f75faa: New `werkmeister machine tokens` lists the daemon tokens in `~/.werkmeister/tokens` that have no workspace folder; `--remove` deletes them (SW-446). Before SW-433 (0.74.0), core tests left tokens there named `create-copy-ws-*`, `jit-snap-ws-*`, `record-init-*`, `switch-init-ws*`, `init-registry-*`, `init-branch-fragment-*`, `mcp-ws-*`, `create-default-*` and `create-origin-*`; run `werkmeister machine tokens --remove` once to clear them.
- 2cce430: SW-455: the generated approval text (ICM contracts, the router's one rule, `pr-rules.md`, the `w9r-pr` skill) no longer accepts a relay "only through check-in", a channel the receiving session cannot see. `/check-in` now marks the file it flips with `(approved via check-in YYYY-MM-DD)`, and that note is the approval. A peer message that claims approval while the file is unchanged, or that comes with a flipped status and no check-in note, is refused: the agent leaves the file as found and asks the person.

  Graduation now also offers a decision whose status line carries an approval note (`status: decided (approved via check-in …)` or `(approved in chat …)`); before, the note hid it.

- 3484a52: SW-463: a `pr watch` wake held for an open but idle Claude session now reaches it without anyone typing. Workspace status rows list `heldWakes` (the sessions with a `wake-nudge-<id>.json`), and the werkmeister plugin's band submits one short prompt when its own session has one, no turn is running and Desktop's wrap_up box isn't waiting. The prompt's UserPromptSubmit hook then delivers and claims the wake as before.

## 0.78.0

### Minor Changes

- a376e19: `pr open`: a `hold: <reason>` field in the PR file opens the PR as a draft, with `Don't merge until: <reason>` at the top of its body, so a PR that waits for a step outside the code can't be merged early. Run `gh pr ready <url>` once the step is done (SW-461).

## 0.77.0

### Minor Changes

- d16406b: SW-189: `harness: codex` — a Codex CLI workspace gets werkmeister's hooks in `.codex/hooks.json` (the standards gate reads `apply_patch` paths, PermissionRequest marks needs-you, the pause gate denies without `continue: false`) and the werkmeister MCP server in `.codex/config.toml` with `default_tools_approval_mode = "approve"` and `tool_timeout_sec = 1800`.

## 0.76.1

### Patch Changes

- e96afd6: A wake `pr watch` holds for an open session is now kept in `.werkmeister/wake-nudge-<session>.json`, and the hook claims it by renaming the file before reading it. Two hooks firing at once no longer both deliver it, and a message `pr watch` adds during delivery is no longer dropped (SW-444). A wake still held in the old `wake-nudge.json` at upgrade is not delivered.
- 24cb424: `pr watch` now wakes the session when an open PR's merge-queue run fails. GitHub drops the PR from the queue while its head checks stay green, so the check rollup never showed it; the wake names `merge queue (<workflow>)` and quotes the failing run's log (SW-454).

## 0.76.0

### Minor Changes

- 63769dd: SW-445: an unknown word after `workspace` or `ws` now fails with `unknown command` and creates nothing. The deprecated `workspace <feature>` form, due for removal in 0.58.0, is gone: use `workspace new <feature>`.
- 9b3acaf: A grouped PR (SW-438) no longer needs a hand edit of `workspace.yml`: `werkmeister workspace new` and `werkmeister workspace init` take `--group <member keys>`, the create form (terminal wizard, browser form, Desktop pane and its `workspaces_pane_fill_create_form` tool) has a **Grouped PR members** field, the `init-workspace` MCP tool takes `group`, and the plugin's next-wave skill folds a triage group into its lead and creates the lead's workspace with `--group`. `WERKMEISTER_GROUP` still works (SW-459).

### Patch Changes

- c160d18: SW-451: `werkmeister issue create --relates` refuses a value that is not exactly one issue key (`SW-29x`, `SW-292,SW-263`) before anything is filed. Only the key's format is checked, not that the issue exists.
- 71b7749: SW-456: killing the generated `with-temp-home` while it waits for host load now ends its `werkmeister internal wait-load` too, instead of leaving it polling for up to 10 min. The generated werkmeister-context.md says that a `with-temp-home` call with no output and only `wait-load` under it is that wait, not a hang, and that `--no-wait` skips it. A workspace gets the new wrapper and text the next time `werkmeister workspace init` runs in it.
- 9c03ab6: SW-462: pr-rules rule 6 says a merge queue's method decides how every PR merges; a PR that needs another method says so and the person bypasses the queue. Grouped with SW-457 (rule 6's grouped exception; `pr gate` warns when a grouped PR's base won't rebase-merge), SW-448 (the no-file-change approval sentence covers peer messages outside check-in only), SW-458 (a chat approval in a PR file is a YAML comment on the status line), SW-449 (the review step fixes a Should fix that shows the change's own text is false), SW-442 (reproduce lists each condition that makes a fix's predicate true), SW-460 (a grouped refactor takes each ticket's scope steps, then commits) and SW-453 (the postmortem's review.md search stays out of the code worktrees).

## 0.75.0

### Minor Changes

- 9ab8223: A workspace can mark itself as a grouped PR with `group: [<member keys>]` in `.werkmeister/workspace.yml`. Its ICM build stages then commit once per ticket and review the range `origin/main...HEAD`, and `propose` keeps the per-ticket commits, asks for rebase and merge, and closes each member after the release (SW-438). The same release: implement stages review before `pr gate --tests` (SW-430), the review brief asks what a newly pre-approved command can reach (SW-431), the first stage's brief rule names no werkmeister files (SW-414), and propose's lint step reads "when it has one" (SW-415).

### Patch Changes

- 8eb783e: SW-410: `pr open` retries a push that GitHub refuses with an SSH auth or connection error (twice, 10 s then 30 s apart), and a push that still fails points at githubstatus.com. When `issue start` can't fetch, its `Worktree:` line says to re-check with `werkmeister issue start`, and the first stage contract (and the w9r-research skill) now re-runs it before going on instead of continuing unchecked. Rule 3 in the generated `_shared/pr-rules.md` runs `pr open` as a harness-tracked background job instead of `nohup … &`.
- c08f22a: SW-436: `issue start`'s stale-CLI fix now reads `git -C <checkout> pull --ff-only origin main`, which works under `pull.rebase=true`. When the origin fetch fails, the `CLI:` line says it could not check, names the fetch error and how to re-check, instead of `currency not checked`.
- 5a04db0: SW-437: every `pr open` run that opens a PR prints one `pr watch:` line: scheduled (where, and its log), or NOT scheduled with `werkmeister pr watch --install`, so a session knows whether a failing check or a conflict will wake it.

## 0.74.0

### Minor Changes

- 149111d: SW-432: `werkmeister issue create --relates <key>` (repeatable) links the new issue "relates to" each key after creating it and prints each link. Every key is checked before anything is filed; a link Jira refuses still prints the new key, then exits 1. The generated `issues-report.md` shows the flag and, in a workspace with an issue, says to pass it for a follow-up.

### Patch Changes

- 7090ac2: SW-353: the generated approval text (ICM contracts, the router's one rule, `pr-rules.md`, the `w9r-pr` skill) now says a message from another session that only says to re-read an output file is not the approval: the file's `decided` or `approved` status is, so the agent acts on it without asking the person again. A message that claims approval with no file change is still not accepted, and a relay that exists only in a message still counts only through check-in.
- 9dbbbbc: `pr watch` now reaches a session that is still open. A wake it holds for a busy terminal session (a conflict, a failed check, a review, a merge) is claimed and handed to that session's hooks: it arrives as context on the session's next prompt or tool call, or blocks its next Stop. It is never sent headless as well, and the workspace card stays `needs-you` until the session gets it (SW-418).
- b5b092c: Under `WERKMEISTER_FIXTURE` (`with-fixture-workspace`, core fixture tests) `claude` and `kubectl` are stubs that fail loudly, like `gh`, unless `CLAUDE_BIN` names a claude; and the caller's `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `KUBECONFIG` and `GH_TOKEN` are blanked for each fixture step (SW-424).
- b5b092c: `WERKMEISTER_NO_WAIT=1` now skips the `pr gate` / `pr open` host-load wait too, not only `with-temp-home`'s; `with-temp-home --no-wait` exports it, so `with-fixture-workspace --no-wait … --then pr gate` runs without a load wait (SW-425). Regenerate a workspace's wrapper with `werkmeister workspace init`.
- b5b092c: `with-fixture-workspace` gains `--fragment <file>` (so `registry sync` runs under the fixture) and `--daemon` (a fake daemon that logs each call); without `--daemon` the daemon address is dead even when the shell exports the real one. `--gate` with a `--services` registry that has no `lib` now exits 2 instead of seeding a change no service maps to. Core tests get `withFakeDaemon` (SW-426).
- b5b092c: Core tests run outside `with-temp-home` (a bare `node --test`, an editor's test runner) no longer write workspace tokens and locks into the real `~/.werkmeister`: `withSandboxHome` now points HOME at its temp home (SW-433). On a machine that ran them, delete the leftovers with `rm ~/.werkmeister/tokens/create-copy-ws-*`; no real workspace has that name.

## 0.73.0

### Minor Changes

- a74391c: New generated `.werkmeister/bin/with-fixture-workspace`: one command seeds a temp fixture workspace (registry, a code repo with a local bare origin, logging fakes for gh and docker, dead Docker, daemon and Jira addresses), runs this workspace's built CLI against it (`--then` chains steps, `--print` shows files, `--gate` adds a ready PR) and removes it. Core tests get the same fixture from `withFixtureWorkspace` (SW-292).

### Patch Changes

- a74391c: `pr open` under `WERKMEISTER_FIXTURE=1` pushes only to a local origin and otherwise prints `push skipped (fixture)`, so an end-to-end fixture run can open a PR with no write to GitHub (SW-381).

## 0.72.1

### Patch Changes

- 8b09898: `pr gate` and `pr open` no longer wait for host load on a diff that touches no service (docs only, `no_service_paths`): lint and the release check run at once, since no test suite runs (SW-303).
- 8b09898: The pr gate's lint, test and release commands now run inside the container through the `with-temp-home` script (inline, with `--no-wait`), so a gate test run can no longer read or write the real `~/.werkmeister` the container mounts (SW-329).
- 8b09898: `with-temp-home` now unsets `CLAUDECODE` and every `CLAUDE_CODE_*` variable (keeping `CLAUDE_BIN`) before running its command, so a test or exercise run from an agent's shell matches a clean shell or CI. Run `werkmeister machine migrate` to refresh an existing workspace's wrapper (SW-332).
- 8b09898: `pr gate` and `pr open` now check the worktree is clean together with the other quick rows (stages, acceptance, approved, repo, exercise, review) and stop there when any fails, before lint and the tests start containers or wait for host load (SW-364).
- 8b09898: `.werkmeister/bin/with-temp-home --no-wait <cmd>` skips the host-load wait without an env assignment, so the agent keeps its one permission rule; the generated allow rules and werkmeister-context.md cover the flag. `WERKMEISTER_NO_WAIT=1` still works. Run `werkmeister machine migrate` to refresh an existing workspace's wrapper and rules (SW-367).
- 8b09898: The gate's acceptance, exercise and review rows now name the table (its heading) and the row that holds a FAIL or a non-PASS result, and the 04_propose contract says every `result` cell in the PR file must be `PASS`, with a pre-fix reproduction in prose (SW-390).
- 8b09898: `pr open`'s record commit force-adds the paths it names, so a workspace created before SW-401 (whose `.gitignore` still ignores `gate-*.log`) gets its "record opened PR(s)" commit with the PR file and logs instead of failing on the ignored pathspec (SW-407).
- 8b09898: `pr gate` and `pr open` check push access first (`git push --dry-run origin <branch>`): with no access they fail within seconds with a ✗ push row naming the git error and how to fix it, and run no lint or tests (SW-408).

## 0.72.0

### Minor Changes

- 7660ca9: `werkmeister internal mcp`, the MCP server the werkmeister plugin and Claude Desktop start per session, is now a thin stdio proxy to the host daemon. Tool calls run in the daemon, which restarts itself on a new build, and the proxy sends `tools/list_changed` when it does, so a rebuild or upgrade reaches every running session without a `/mcp` reconnect (SW-344).

  **This upgrade needs one `/mcp` reconnect or session restart**, as will any later change to the proxy itself (release notes will say). The daemon must be running: `werkmeister machine setup` (macOS) or `werkmeister infra connect`. When it is down, a tool call says so instead of running old code.

### Patch Changes

- 7660ca9: `claude-resume` and `pr-reconcile` open a VS Code terminal when called from the Claude Code VS Code extension, which sets `CLAUDE_CODE_ENTRYPOINT=claude-vscode` and no `TERM_PROGRAM`; before, they opened Terminal.app (SW-409).

## 0.71.3

### Patch Changes

- 178fba3: Docs: fix stale sample output and "What it does" steps in the status, up, services, connect, test and down help pages and man pages; drop the "formerly sandbox" rename history from the READMEs; `docs:gen` marks UI-only MCP tools from each registration's own `_meta`; changeset README and `npm pack` prepack notes.

## 0.71.2

### Patch Changes

- 86741d7: The ICM spec stage asks how an existing user turns the change on (the setup or config path and its doc, or none needed), and maps the answer to an acceptance criterion (SW-111).
- 86741d7: ICM test steps and the `fix.md` / `exercise.md` they write name every skipped test with its skip reason and where it ran instead (workspace container, gate or CI) (SW-125).
- 86741d7: The ICM research stage greps tests and fixtures for the exact value a change alters and lists the hits, instead of asserting that no test covers it (SW-242).
- 86741d7: The first ICM stage says what to do when the root cause lies outside the brief's stated scope: record it, carry on with the smallest change that reaches it, and list it first under Recommendations for reviewer (SW-275).
- 86741d7: The ICM spec stage names every active standards row, loads the ones whose Applies-when matches a file the spec changes, and lists each ticket-vs-standard conflict under `## Conflicts` in `spec.md` (SW-288).
- 86741d7: The ICM test step shows the log redirect wrapping the whole `&&` test chain (`{ <test command>; } > <log> 2>&1; echo "exit $?"`), so the turbo output no longer spills into the tool result (SW-334).
- c438582: SW-342: a workspace created from an issue now takes `services:` from the service names the issue spells out (within the chosen repos), so a plain `feature up` starts them. When nothing is local, `feature up` names the on-demand services and prints `start one with: werkmeister feature up --service <name>`, and the generated `werkmeister-context.md` How to validate says the same.
- 86741d7: Every ICM template's first stage now starts by writing `## Goal`, `## Acceptance criteria` and `## Open questions` into `BRIEF.md` from the issue (or the starting prompt) when the brief has no criteria yet, so later stages and self-checks have a list to walk (SW-345).
- 86741d7: ICM build stages (bugfix fix, feature and refactor implement) read `git diff` in each touched repo and tick off each settled edit before running the tests, so an edit that never reached the file is caught (SW-351).
- 86741d7: The ICM research stage greps the tests for whole-module mocks (e.g. `vi.mock("<module>"`, `mock.module`) of each module the change adds an export to, and lists every hit as a fixture to update (SW-365).
- 86741d7: When the first ICM stage writes the brief's acceptance criteria, a change to generated text is checked by a fixture run of the built generator; regenerating the workspace's own file is a post-release check (SW-374).
- 86741d7: The ICM reproduce stage judges each repro run by its exit code, or by a check shown to fail on a known-bad run, never by grepping test output (SW-392).
- 86741d7: The ICM propose stage runs the repo's lint command after adding the release entry and before committing, so a bad changeset fails there instead of at `werkmeister pr open` (SW-399).
- 86741d7: The bug template in `_shared/issues-report.md` keeps **Actual** and **Evidence** for what was observed, with each statement marked observed or inferred, and sends inferred causes to **Suspected cause** (SW-400).

## 0.71.1

### Patch Changes

- ed5e14c: `pr gate` with a paused container now fails with a clear ✗ "paused: press ▶ Resume on its card, then rerun" row instead of a lint/test failure from `docker exec`, and no longer ticks the paused container as running (SW-391).
- ed5e14c: Resume no longer runs a headless `claude -p --resume` beside an open interactive session: a headless turn's `SessionEnd` can't erase the open session's live record, and Resume checks for an interactive `claude` running in the workspace before it goes headless, leaving the "continue" nudge for it instead (SW-397).

## 0.71.0

### Minor Changes

- 057962d: SW-388: ICM feature and refactor implement stages, and the bugfix/incident exercise stage, end with a code review step. A fresh subagent runs `ponytail:ponytail-review` over each code worktree's uncommitted diff, every Must fix is fixed in place, and the stage writes `output/review.md` with a PASS/FAIL row per worktree. The bugfix/incident exercise stage now loads the coding standards, since the review may change code there. The PR gate has a new `review` check: it fails when `review.md` is missing or has a row that is not `PASS`, and `skip_review: <reason>` in the PR file skips it. Existing workspaces are unaffected: the gate asks for a review only when a stage's `CONTEXT.md` names `review.md`, which happens once `werkmeister workspace init` re-renders the contracts (init rewrites every stage contract).

## 0.70.2

### Patch Changes

- d99e9ea: SW-319: the plugin's install check (`skills/install-check/check.sh --fix`) brings a stale `dist` up to date after a `main` pull. It runs `corepack pnpm install --frozen-lockfile`, then `corepack pnpm turbo run build --filter=werkmeister`, so core is rebuilt before the CLI bundles it. It prints `FIX` only when the rebuild succeeds; a failed rebuild prints the first error lines and no longer refuses the next prompt of every session.
- beeaab4: `workspace create` no longer doubles the issue slug when the feature name already starts with it (SW-370).
- 924600e: `werkmeister workspace close`, refusing a workspace with a merged PR, now says that a PR which ships no release needs `release: none` in its PR file. The PR rules and docs say a change that ships nothing sets `release: none` beside `skip_release`; `skip_release` alone still waits for a release tag in a `ship: tag` repo (SW-393).
- d9ef46e: `werkmeister workspace close` names the `release: none` fix only for a merged PR that set `skip_release`, so a PR waiting for its release tag is no longer told to skip it. `werkmeister pr status` says `merge commit unknown` when a merged PR file has no `merge_sha`, instead of a garbled line (SW-393).
- beeaab4: Generated allow rules now cover the stage test commands run through `with-temp-home` (each `&&` segment, for every service of the workspace's repos) and the `env WERKMEISTER_ROOT=… node --test` fixture form, and werkmeister-context.md names those rules; headless sessions are no longer refused (SW-398).
- beeaab4: The workspace record keeps the gate and pr-open logs: `.gitignore` no longer ignores `gate-*.log` and `pr open` commits them with `pr-open.log` (SW-401). Existing workspaces keep their old ignore line.

## 0.70.1

### Patch Changes

- a44dd23: Harness interface: `HarnessAdapter`'s session types are harness-neutral and the detached turn runner is shared across harnesses (SW-383). No user-visible change.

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

- 2d51f5d: SW-361: the CLI bundle (`werkmeister#build`) is no longer turbo-cached. Its build stamp (HEAD plus the dirty flag) is not a turbo input, so a build cached from an uncommitted tree replayed after the commit with a stale stamp, and the PR gate's `bins.test.ts` failed on the stale-build notice. The bundle rebuilds in under a second on every run.
- 8b10ce8: SW-363: a branch-built CLI run on the host (a test without `with-temp-home`, a worktree's `machine config` or `machine setup`) no longer writes its own worktree into `~/.werkmeister/config.yaml` and `env.sh` as `werkmeister_root`. The writers keep the stored value and warn unless the running checkout is the `werkmeister` on PATH; to move it by hand, edit `config.yaml` and run `werkmeister machine config --write`.
- ab6d40a: `workspace close` passes a clean code worktree left on a detached HEAD after the merge (its branch deleted, no untracked files, nothing missing from origin's default branch) with "nothing to hand off" instead of refusing with "no branch to push (detached HEAD)" (SW-372). A detached worktree that is dirty or holds a commit not on origin still refuses, and the message now says why.

## 0.67.0

### Minor Changes

- b0496a9: SW-188: a generic MCP adapter. `werkmeister workspace new --harness mcp` (config `harness`, env `WERKMEISTER_HARNESS`) generates a workspace for any agent harness with MCP and skills: `AGENTS.md` instead of `CLAUDE.md`, skills in `.agents/skills`, no subagents, and hooks reported as unavailable (`hooks: unavailable on mcp …` at init and `up`, the `hooks` MCP tool's new `hooks` field, a note in `AGENTS.md`) rather than silently missing. The harness connects to the host daemon at `http://127.0.0.1:3002/mcp`; `docs/harnesses.md` says how for Codex CLI, Cursor and Copilot CLI.
- 06a3f28: SW-195: `claude-resume` and `pr-reconcile` open a VS Code integrated terminal when the caller runs in VS Code (`TERM_PROGRAM=vscode`, or `WERKMEISTER_LAUNCHER=vscode|terminal` to force either), through the extension's new `vscode://jbbz.werkmeister-vscode/claude?workspace=…&mode=…&session=…&prompt=…` URI handler; Terminal.app elsewhere, as before. `claude-resume` takes an optional `prompt` sent as the session's first message, and both tools report which `launcher` opened.

## 0.66.3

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

- 1f1894f: SW-357: `feature restart` help says a registry or `services.yaml` change needs `feature up`, not restart.
- d543024: Machine config writes (`werkmeister machine config --write`, `machine setup`, `machine migrate`) refuse inside a workspace container with `INSIDE_CONTAINER`: the container's HOME is the host home and `~/.werkmeister` is bind-mounted, so a write there pinned the host's `werkmeister_root` and `env.sh` to the container's `/app/apps/cli` (SW-354). A config relocated with `WERKMEISTER_CONFIG_FILE` is still written. The `setup_run_pending` test, which did the writing from the PR gate's container, now stubs the writers.
- a2a7db3: `werkmeister feature up` commits the `.claude/settings.json` and `.werkmeister/claude-permissions.json` it rewrites on the record branch (`chore: refresh Claude settings`), the way `workspace create` commits them, instead of leaving them uncommitted when a werkmeister upgrade added a permission rule since the workspace was inited.

## 0.65.0

### Minor Changes

- 7fa111c: `werkmeister pr status` (and the PR watch pass) now notices a merged PR that changes its repo's `.werkmeister/services.yaml` fragment. By default it prints `registry sync needed: <repo> fragment changed in <url>` and shows it on the workspace card. With `sync_on_merge: auto` in the fragment's `repo:` (or in `services.local.yaml` under `repos.<repo>`), it fast-forwards the clean source checkout, runs `registry sync`, prints what changed and names the running features to bring up again with `werkmeister feature up`.

### Patch Changes

- 5c4353f: SW-338: `werkmeister feature up --service <svc>` now regenerates the Caddyfile and reloads Caddy after the service starts, so the feature cookie reaches this workspace's container instead of falling through to another workspace's upstream.

## 0.64.2

### Patch Changes

- 3c8f294: SW-336: `werkmeister pr gate` (and `--tests`) runs each touched service's test in that service's own container, starting it on demand with its setup service, whatever its `type`. Before, a touched `web` service's test ran in whichever sibling container was running or started (e.g. an `api` service's), with the wrong image and `node_modules`. Lint and the release check still use any one container of the repo.

## 0.64.1

### Patch Changes

- d1f17bc: A workspace whose worktree is the werkmeister repo now pre-approves the built CLI run through its temp-HOME wrapper (`Bash(<workspace>/.werkmeister/bin/with-temp-home <worktree>/apps/cli/werkmeister:*)`), so the auto-mode classifier no longer refuses a CLI-level exercise. The bare wrapper is still never allowed. Existing workspaces pick the rule up with `werkmeister machine migrate`.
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

### Minor Changes

- 7207f93: The host daemon now knows which build it loaded (SW-306). `werkmeister daemon status` shows it, or `stale (loaded <x>, on disk <y>)` after a rebuild or upgrade; the CLI warns once per run when it reaches a daemon on another build; and under launchd the daemon restarts itself on the new build once no call or queued feature is in flight.

### Patch Changes

- d2f4b65: An autonomous workspace's `BRIEF.md` now has exactly one `## Run limits` section: a copy that the `starting_prompt` or description brings along is dropped, so only the canonical limits (`werkmeister feature up`/`feature stop`, `werkmeister infra proxy-reload`) remain and the brief no longer contradicts itself (SW-308).
- 135cd3a: `pr gate` / `pr open`: a failed lint, test or release row now names the failing tests (`not ok`, `✖`, `×`, `FAIL` lines from anywhere in its output) above its tail, and saves the whole output to `.werkmeister/gate-<repo dir>-<row>.log` in the workspace root, printing that path (SW-317).
- c0b4184: SW-304: the generated human checks, the ICM one rule, `pr-rules.md` and the `w9r-pr` skill now say a direct chat reply from the person ("decided", "approved", "proceed") counts as the approval: the agent flips the status itself and notes it, e.g. `(approved in chat YYYY-MM-DD)`. An approval relayed by another session counts only when it arrives through check-in.
- 1843168: SW-313: a `pr watch` wake can now fix the PR in a workspace without `autonomous`. The headless turn gets the workspace's autonomous allow and deny rules, and the pass waits for it. Refused calls that left the fix behind (uncommitted edits or unpushed commits) show as `auto-fix blocked: needs approval — …` in the log and as `needs-you` on the workspace card; refusals the agent got around are one `refused and retried` log line. A wake for a session that is still open, idle included, is held (with `needs-you`, `waiting for your open session: …`) instead of forking that session's history.

## 0.60.2

### Patch Changes

- a9d211b: SW-187: Claude Code-specific code now sits behind a harness interface (`harness()` returning a `HarnessAdapter`), with the Claude adapter under `harness/claude/` in core, the MCP server, the CLI and the VS Code extension. That covers the `claude` CLI calls, `CLAUDE.md` and hooks generation, the transcript reader, usage and pricing, session driving, the 4 `claude-*` MCP tools, `detect --assist`'s Agent SDK resolver, the `claude --continue` terminals, `wrap_up` and PR rule 5's Desktop sentence. No behaviour change: generated workspace files and the MCP tool list are identical, and every old export from `werkmeister-core` still resolves.
- 59a55f9: SW-294: the `docker context inspect` fallback that picks the Docker endpoint now waits 30 s instead of 10 s, so a load-starved CLI no longer sends werkmeister to the default socket (a different daemon on OrbStack or Colima).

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
- df3b424: SW-285: `with-temp-home` keeps `DOCKER_CONFIG` at the caller's `~/.docker`, so `docker compose` works under a temp HOME; the workspace lookup compares real paths, so a `/var/…` workspaces root matches a `/private/var/…` cwd on macOS; and the cli validate text gives the exact `pwd -P`, `init --feature`, `feature up|stop|down <name>` sequence.
- 5381f39: The `list-workspaces` widget falls back to the list it opened with when the host refuses its own server calls (the Desktop Code tab answers them with "IPC not available"), instead of showing "Couldn't reach the host".

## 0.59.4

## 0.59.3

### Patch Changes

- c6107f6: A workspace's `starting_prompt` (distilled from the ticket) and its autonomous `BRIEF.md` no longer list machine-writing steps (`werkmeister registry sync`, `werkmeister infra proxy-reload`, `npm link`, global installs) as run steps; they move to an `## After merge` note, so the brief no longer contradicts its run limits (SW-296).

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

- 8d6063f: SW-230: a `services.yaml` service can be image-only: `image:` with no `repo:`, plus an optional `internal_port`/`port_offset` and `command`. `workspace init` accepts it (a service with neither a repo nor an image is still an unknown service), and the compose template renders it like an app service, with no repo mount, `working_dir` or build, and the image's own CMD unless `command` is set. A fixture workspace can now run a real `up` → `stop` → `down` on e.g. `nginx:alpine`. Declare it in the machine `services.yaml` or its overrides, not in a repo fragment.
- 80b6117: SW-249: the generated `.devcontainer/devcontainer.json` passes `CLAUDE_CODE_OAUTH_TOKEN` from the host at every attach (`remoteEnv`, `${localEnv:CLAUDE_CODE_OAUTH_TOKEN}`), so a container started with a `claude setup-token` token set needs no Claude login, and no generated file holds the token. Every workspace's container now mounts one shared `~/.claude` volume, `werkmeister-claude-home`, so you log in once; each container still reaches only its own workspace, because the werkmeister registration lives outside the volume and sends that workspace's token. Close-out never removes the shared volume. The per-workspace `features-claude-home-<workspace>` volumes from 0.54.0 are no longer used; drop them with `docker volume rm`.

## 0.57.0

### Minor Changes

- 9a5366e: SW-216: `werkmeister workspace init --no-build` (old spelling `init-workspace`) writes compose.yml and the context files but skips the `docker compose up --build --no-start` image build, so a built-CLI exercise against a fixture makes no docker call. The default is unchanged. The `cli` and `werkmeister-core` validate text names the flag.

## 0.56.0

### Minor Changes

- d8c9205: SW-160: `werkmeister pr watch` is werkmeister's own auto-fix. While a PR is open, each pass wakes the session that opened it, in one message, when a check on the head commit fails (with the first error lines of `gh run view --job <id> --log-failed`), when a review or comment arrives (quoted), or when the PR conflicts with its base (with the base commits that moved). Each event is claimed once in the PR file (`notified_checks`, `notified_review`, `notified_conflict`). A terminal or VS Code session whose transcript changed in the last 5 minutes is held and woken on a later pass, so a headless turn never runs beside a live one. PR rule 5 no longer turns on the desktop app's Auto-fix (`ccd_pr set_monitor`), and `pr open` no longer prints the `<pr-created>` marker.

## 0.55.1

### Patch Changes

- ed3210a: SW-222: a workspace with no services now gets `services: {}` in its compose.yml instead of a bare `services:` (YAML null), so `docker compose` no longer rejects it with "services must be a mapping".

## 0.55.0

### Minor Changes

- b64c8ea: SW-186 (breaking): the CLI is grouped by noun — `feature`, `workspace` (`ws`), `pr`, `issue`, `infra`, `machine`, `budget`, `daemon` and `internal` — e.g. `up f` is now `feature up f`, `init-workspace` is `workspace init`, `close-out --abandon` is `workspace abandon <reason>`, and the hook commands are `internal gate|pr-guard|agent-state|session-end`. Every old spelling still runs, with the same arguments, and prints one deprecation line on stderr; they are removed in 0.58.0. `werkmeister --help` lists the groups.

  After upgrading, run `werkmeister machine migrate` (`--check` first to see what it would change): it rewrites each workspace's hooks, permission rules and `with-temp-home`, replaces the stale `SANDBOX_MCP_TOKEN` in `secrets.env`, and points Claude Desktop at `werkmeister internal mcp`. Upgrade the CLI and the Claude Code plugin together, and restart open Claude sessions.

  Also: `feature up <f> --service <name>` starts one service (SW-132); `machine config --check` names `--write` only for problems it fixes (SW-162); new `budget status` and `daemon status|install|uninstall|restart`; gen-docs writes one man page per `noun verb`.

### Patch Changes

- e302406: MCP: `resources` and `intercepts` declare an outputSchema, so clients validate what the VS Code extension polls, and every tool now declares `readOnlyHint` (SW-241).

## 0.54.0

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
- 8551954: SW-229: `list-workspaces` results no longer fail an MCP client's output-schema check (its schema was missing `model`). Every MCP tool with an `outputSchema` now declares `readOnlyHint`, and a test validates each read-only tool's result against its schema the way a client does after `tools/list`.
- a69799c: SW-235: an autonomous workspace's BRIEF.md no longer tells the agent to ask the user about its open questions. `## Open questions` drops the "Ask / Confirm with the user …" sentences that follow each question, and says to decide each one per the run limits and record the choice under `## Recommendations for reviewer`. Interactive briefs are unchanged.

## 0.52.0

### Minor Changes

- 08536f2: The HTTP MCP server on port 3002 is now the host daemon (SW-184). Each workspace gets its own token, so a dev-container agent can drive that workspace's lifecycle (and only that workspace's) through the daemon. The VS Code extension and the SessionEnd auto-stop go through the daemon too.

  - **Per-workspace tokens:** `init-workspace` writes `~/.werkmeister/tokens/<workspace>`, with a copy in the git-ignored `.werkmeister/token`. On `/mcp` the token lists only that workspace's verbs and refuses any other workspace (code `SCOPE`). `close-out` deletes it.
  - **New endpoints:** `POST /api/tool` (machine token) for host thin clients, and `GET /api/logs/stream` (SSE) for following logs.
  - **New tools:** `clean`, `stats`, `optimize`, `cache`, `registry`, `resources` and `intercepts`.
  - **VS Code:** the extension's status (5 s), resources (30 s), intercepts, close-out and log follow now go through the daemon. It shows "werkmeister daemon not running" when the daemon is down.
  - **SessionEnd auto-stop:** `stop --if-idle` hands the stop to the daemon, and falls back to a local stop when the daemon is down. The hook fast paths (`hooks gate`, `pr-guard`, `agent-state`) are unchanged.
  - **Test switch:** `WERKMEISTER_FIXTURE=1` keeps a run off Caddy, k8s forwards, telepresence, `/etc/hosts` and the real `gh`.
  - **Fix:** the `status` tool's output schema accepts every workspace field, so an MCP client that lists tools first no longer rejects its result.
  - **Port setting:** `overrides.mcp_port` / `WERKMEISTER_MCP_PORT` now sets the daemon's port.

  **Breaking, on upgrade:**

  1. On macOS, run `werkmeister setup` and accept "Install the launchd agent?". It installs `com.werkmeister.daemon`, which keeps the daemon up, and replaces the 3002 process `connect` started. Elsewhere, keep using `werkmeister connect`.
  2. Re-run `werkmeister init-workspace` in every open workspace. It writes the workspace token and regenerates `.mcp.json`. The pre-SW-106 `x-sandbox-feature` header is no longer read.
  3. Container agents set `WERKMEISTER_MCP_TOKEN` from the workspace's `.werkmeister/token`, not `~/.werkmeister/mcp-token`.
  4. Reload VS Code windows so the extension picks up the change.

  **Rollback:** reinstall the previous version and run `launchctl bootout gui/$(id -u)/com.werkmeister.daemon`. Older versions ignore the token files.

- e75909c: SW-206: `werkmeister close-out` (shipped and `--abandon`) writes `usage.md` and `usage.json` into the workspace record before the folder is removed, committed and pushed with `closeout.md`. They hold token totals by model, the USD estimate, per-session rows (first and last turn, turns, models), wall-clock time, approximate per-stage timing, and the run's werkmeister version and commit, model, autonomous setting and ticket. `closeout.md` gets a one-line `Usage:` summary. A retry after a failed removal keeps the first snapshot; a workspace with no transcripts still gets one that says so. The `workspace-usage` MCP tool's sessions gain `firstTurn`, `lastTurn`, `turns` and `models`.

### Patch Changes

- d1fc18a: SW-198: `pr open` prints the full gate output (`<repo>: gate passed` and every ✓/✗ row, the same text as `pr gate`) before it pushes, not only when the gate fails.
- a8203cc: SW-219: for a repo whose registry entry has a gate `lint` command, the generated `werkmeister-context.md` How to validate test commands end with `&& <lint>`, so the implement stage that runs them catches a format error before `werkmeister pr open`. Repos without `lint` render unchanged; the PR gate's own lint row is unchanged.

## 0.51.1

### Patch Changes

- 5e12dac: SW-209: `pr gate` and `pr open` wait before each lint, test and release check while the host's 1-minute load is above `budget.host_load` (default twice the CPU count, `0` off), for up to 30 minutes, then run anyway and say so; `--no-wait` skips the wait. A failed check ends with the host load, and the generated `with-temp-home` prints the host load when its command fails, so a timeout under load reads as load.

## 0.51.0

### Minor Changes

- 2d1822c: `werkmeister --version` (and `-V`) prints the CLI version.

### Patch Changes

- a6b8980: SW-205: workspace records no longer push to a stale repo. `werkmeister setup --check` now fails when `repos_root/sandbox-workspace`'s origin isn't `overrides.workspace_repo` (or the `<gh user>/sandbox-workspace` default), naming both URLs; SSH and HTTPS forms of the same owner/repo match. `werkmeister setup` asks before repointing origin to the configured HTTPS URL, keeps the old URL as a remote named after its owner, then fetches; non-interactive runs change nothing and print the commands. It never fetches a mismatched origin. `werkmeister workspace` refuses to create a record worktree until they match.
- f553851: A workspace description containing `'`, `"`, `$`, `#` or `\` no longer breaks docker compose: `init-workspace` writes such values to `.env` in double quotes, and re-runs read them back unchanged (SW-207).

## 0.50.2

### Patch Changes

- f9a45e5: SW-183: lock waits no longer block the event loop. `sandboxLock` now awaits a timer between retries instead of `Atomics.wait` and always returns a promise, so two concurrent `up` calls through the HTTP MCP server both finish instead of hanging the server (the Caddyfile lock had no timeout) or failing after 30 s (the slot lock).

## 0.50.1

### Patch Changes

- 18d4490: SW-193: a merged PR that needs no release now reaches `shipped`. When the gate's release check runs and reports nothing to bump (changesets' `NO packages to be bumped`), `werkmeister pr open` writes `release: none` into the PR file, and `werkmeister pr status` ships that PR on merge instead of waiting for a release tag that will never contain it, so close-out is no longer stuck. A PR that needs a release still waits for its tag, and `skip_release` still only skips the gate's check.
- 16e90f7: SW-194: `werkmeister pr gate` and `pr open` fail fast when a PR file's `repo:` is not the code worktree's `git remote get-url origin` (SSH and HTTPS forms, with or without `.git`). The `repo` row names the field and shows both values, where the mismatch used to surface as a `gh pr create` GraphQL error. The Stage 04 contract and PR rules now say to take `repo:` from that command.
- 3c5fda4: SW-196: `init-workspace` and `workspace` regenerate `~/.werkmeister/services.yaml` from the repo fragments first, so a fragment change merged to main reaches the next workspace's werkmeister-context.md without a manual `werkmeister registry sync`. A hand-written registry is left as is, with a warning.
- 5d2bdcf: SW-199: `pr open` with PR files that exist but are not approved now lists each file and its status (`pr-app.md is at status: draft; set status: approved to open it.`) instead of telling the person to write a file that is already there. "No matching PR file … Write …" is kept for a workspace with no PR files.

## 0.50.0

### Minor Changes

- 050e6a6: SW-181: a file-backed scheduler. A slot is leased in `~/.werkmeister/scheduler/leases.json` the moment it is allocated, so back-to-back creates get distinct slots, and `up`, the gate and `pr open` never move a leased slot: they fail naming whoever sits on it. `up` admits a feature only when the budget (Docker's memory minus 1G and its CPUs by default, `budget:` in config.yaml to override) has room for its memory reservations and CPU limits; otherwise it waits in a queue, its session is held like a pause, and it starts when another feature stops or on the `pr watch` tick. A person's `up` may stop an autonomous feature to make room (`budget.preempt: false` turns it off). The gate checks its ports are free before starting anything, `status` shows the queue, and generated compose sets `memswap_limit` equal to each memory limit.

## 0.49.0

### Minor Changes

- 4634103: SW-180: `werkmeister --help` groups its commands (Everyday first, Internal last), and each command's `--help` ends with its long help from `apps/cli/src/commands/<command>.help.md`. The same files generate the users guide's command reference and new man pages (`man werkmeister`, `man werkmeister-up`), which a global install links. Commander is now 14.

## 0.48.0

### Minor Changes

- e73d2b1: `werkmeister pr gate` runs a repo's lint/format command, set by `lint:` in its fragment's `repo:` block, as a `lint` row; a failure blocks `pr open` (SW-133).

## 0.47.4

### Patch Changes

- 5eca196: SW-143: every ICM exercise step (feature and refactor `implement`, bugfix/incident `exercise`) now says what to do when the change has no service to restart: build it, then exercise the built artifact as its Validation text in `werkmeister-context.md` says. The templates stay app-agnostic; how to exercise a given library or CLI comes from its service's (or archetype's) `validate:`. The werkmeister repo's own `cli` and `werkmeister-core` services now carry the full recipe there: run the built binary from a temp folder against a fixture workspace with seeded config and `WERKMEISTER_CONFIG_FILE`, write-capable commands only against the fixture, read-only ones (e.g. `werkmeister skills check`) from the real workspace. Existing workspaces pick it up after `werkmeister registry sync` and the next `werkmeister init-workspace`.

## 0.47.3

## 0.47.2

### Patch Changes

- af8f975: `pnpm turbo run build --filter=werkmeister` rebuilds `dist/mcp.js` after a commit that changes only `apps/werkmeister-mcp` (SW-131). `apps/cli` now declares `werkmeister-mcp` as a workspace dependency, so turbo's hash for `werkmeister#build` covers the sources esbuild bundles into `mcp.js` and the rebuild command in the stale-build warning clears the warning instead of replaying a stale cache. A test keeps `BUNDLE_SOURCES` and the declared dependencies in step.

## 0.47.1

## 0.47.0

### Patch Changes

- 46e350c: A new workspace's record branch and code worktree branches track their own `origin/<user>/<workspace>` instead of `origin/main` (SW-146), so the first plain `git push` creates the remote branch instead of failing on a push.default mismatch. Existing workspaces are not migrated; `git push -u origin HEAD` still fixes one.

## 0.46.0

### Minor Changes

- 9273365: SW-136: `werkmeister config` with no arguments is now read-only — it prints the resolved config (what `--show` printed) and changes nothing. Writing `config.yaml`, `env.sh`, `~/.zshenv` and the Desktop MCP config takes `--write` (the wizard on a TTY, as the bare form ran before) or a value to set (`--repos-root`, `--workspaces-root`). `--show` still works; the `--check` hints now say `werkmeister config --write`.

## 0.45.0

## 0.44.4

### Patch Changes

- 8ba5b70: SW-145: `werkmeister pr open` prints a `<pr-created>URL</pr-created>` line for each PR it opens, so the Claude desktop app counts the session as the opener and `set_monitor` with `auto_fix: true` is allowed. Rule 5 in the generated `pr-rules.md` now says: when `set_monitor` is refused, don't retry; ask the person to turn Auto-fix on from the PR bar, and don't rely on `get_status` to confirm it.

## 0.44.3

### Patch Changes

- 65e4060: SW-118: the PR gate now tests a branch's own container settings. When the branch's `.werkmeister/services.yaml` renders a touched service differently from the workspace `compose.yml` (a new `environment:` entry, `node_modules_volume`, image, …), `pr gate` / `pr open` start that service from a gate-only `compose.gate.yml` rendered from the branch, run its tests there, then recreate it from `compose.yml` (or stop it, if it wasn't running). Before, the tests ran in containers built from the machine registry, so such changes were never tested.

## 0.44.2

### Patch Changes

- ff1cff8: SW-109: when `pr open` (or any lifecycle move) can't read the issue, it retries the read once, and if that fails too the warning now gives the reason (Jira's HTTP status and message, the network error code, the MCP fallback, or `gh`'s error) and the `werkmeister issue update <ref> --status … --comment …` command that makes the move by hand. `werkmeister issue view` prints the same reasons when it can't read an issue.
- 5dde4d0: SW-112: `werkmeister pr new` refusing over an open or approved PR file now adds "If it has merged, run werkmeister pr status first to record it.", since the file may only be stale.
- 9961fe6: SW-113: `werkmeister issue`, `notes`, `skills` and `hooks gate` find their workspace by the same rule as `init-workspace`: the folder directly under `paths.workspaces_root` (or `~/workspace`) that holds the current folder. A run with a temp config no longer resolves a real workspace from its current folder, and a command run inside a code worktree resolves the workspace instead of stopping at the worktree's own `.werkmeister/`. Migration: a workspace kept outside those roots is no longer found by these commands; move it under `workspaces_root`, or point `workspaces_root` at its parent with `werkmeister config`. The 03_implement contract's exercise step now says to run a CLI from a temp folder, not only with a temp HOME.

## 0.44.1

### Patch Changes

- 180e74f: SW-117: the `postmortem` skill (step 5) and `docs/workspace-lifecycle.md` § Post-mortem rank the actions for a lesson: a shipped change through an SW issue first, a standards edit second, and a memory entry only for one person's own preferences, since that memory is per-machine and never ships with werkmeister. "Already enforced by `<check>`" is now an allowed action.

## 0.44.0

### Minor Changes

- fd482b8: `werkmeister registry sync` skips repos listed in `disabled_fragments` in `~/.werkmeister/services.local.yaml`, leaving their services, setup_services and infrastructure out of the registry, and reports each skip. (SW-129)

### Patch Changes

- a57e706: SW-128: the stale-build warning no longer fires when HEAD moved only outside the CLI bundle's sources (`apps/cli`, `apps/werkmeister-mcp`, `packages/werkmeister-core`, `pnpm-lock.yaml`). turbo replays a cached `dist` for such a commit, still stamped with the older SHA, so the warning appeared after every docs-only pull and the rebuild it named could not clear it. The PR gate's cli tests now pass in the docs-site container: `bins.test.ts` no longer sees that warning, `lifecycle_own_container.test.ts` sets `WERKMEISTER_FEATURE`, and the docs-site container gets 2G (512M and 1G OOM-killed a cold cli typecheck and test run there).

## 0.43.0

### Minor Changes

- 3bd6bf5: SW-104 ready work: `werkmeister issue ready [--project <name>] [--json]` lists a project's open work in priority order, from its board's ready column in board rank when it has a board, else the scope's open issues. Issue trackers gain `listReady(board?)`. The `next-wave` skill moves into the werkmeister plugin and reads its tickets from `issue ready` on a machine with projects.
- 75bdd3d: SW-108: a post-mortem comes before close-out. `close-out` (CLI, MCP, pane, VS Code) refuses while the workspace has no `postmortem.md`, unless `--skip-postmortem "<reason>"` (MCP `skip_postmortem`) gives a reason, which goes in `closeout.md`. The new werkmeister `postmortem` skill gathers the run's problems, agrees a change for each with the person, writes `postmortem.md` and turns each change into an SW issue, standards edit or memory entry. The ICM route table, propose and spike checks, `pr-rules.md` (ICM and JIT) and `w9r-pr` send agents there before close-out, and the handoff commits `postmortem.md` to the record branch.

## 0.42.0

### Minor Changes

- ba48455: SW-105: the `/workspaces` pane's cards group their buttons by what they act on, one labelled row each: `session` (⇆ Open beside, which replaces ↗ Continue in Desktop and falls back to opening the session in place when the app won't split it; Continue in Terminal / VS Code; ＋ New session; 📌 Pin), `containers` (Up / Resume, Stop, Pause, Restart, Down, then Logs and Open feature ↗ while they run) and `work` (Refresh PRs, Open issue ↗, Close out, Abandon…). The `⋯` menu is gone. Logs opens a Terminal window following the containers' logs (new `followLogsInTerminal` in werkmeister-core). The dashboard, MCP App and VS Code are unchanged.
- a1aec1f: SW-106: the old "sandbox" name is gone. **Run `werkmeister migrate` once after upgrading.**

  Breaking:

  - The `sandbox` command is removed. Use `werkmeister` or `w9r`. Shell completion now covers both, in a `# >>> werkmeister completion >>>` block.
  - `~/.sandbox` and a workspace's `.sandbox/` are no longer read, and neither is a repo's `.sandbox/services.yaml` fragment. `werkmeister migrate` moves `~/.sandbox`, and `werkmeister migrate --workspaces` renames workspace dot-dirs. The CLI says so when it finds `~/.sandbox` without `~/.werkmeister`.
  - `SANDBOX_*` environment variables are no longer read, and every exported name is now `WERKMEISTER_*` (`env.sh`, compose, container env, `WERKMEISTER_SLOT`, `WERKMEISTER_MCP_TOKEN`, …). `migrate` regenerates `env.sh` and swaps the `~/.zshenv` block.
  - Config keys: `paths.sandbox_root` is now `paths.werkmeister_root`, and `overrides.sandbox_issues_project` is now `overrides.werkmeister_issues_project`. The `${SANDBOX_ROOT}` volume placeholder is now `${WERKMEISTER_ROOT}`. `migrate` rewrites `config.yaml`, `services.yaml` and `services.local.yaml`.
  - The `/__sandbox` selector alias is removed. Use `/__werkmeister`.
  - The legacy `sandbox-shared` network is removed (services stay on `werkmeister-shared`), the Jaeger container is now `w9r-jaeger`, and the tools dir is `/opt/werkmeister-tools`. Recreate the shared infra once (`werkmeister down infra`, then `werkmeister connect`).
  - Workspace skills are now `w9r-*` (were `sb-*`), and the generated context file is `.werkmeister/werkmeister-context.md`. The next `init-workspace` removes the old copies.

  Transition: workspaces now send `X-Werkmeister-Feature` and export `WERKMEISTER_FEATURE`. `X-Sandbox-Feature` and `SANDBOX_FEATURE` are still read, and still exported, until every workspace has re-run `init-workspace` and Playwright suites read the new name.

  Also renamed: CLI help, banners and errors, MCP tool descriptions, skills, generated `CLAUDE.md` and stage contracts, the feature selector page, the VS Code extension's titles and category, and the docs. The VS Code command, view and setting IDs keep their `sandbox.*` names, so keybindings keep working. A new `pnpm run name:check` fails CI on any new "sandbox" outside the kept names.

## 0.41.0

### Minor Changes

- 810e41b: SW-104: projects. A `projects:` map in `~/.werkmeister/config.yaml` names tracking strategies — a tracker (Jira project key, or GitHub org and optional repos), an optional board, and its own `issue_statuses` — so one machine can work on a Jira-tracked product and a GitHub-tracked one. A workspace records its project as `project:` in `workspace.yml` (`--project` on `workspace` / `init-workspace`; the create form and wizard ask after the issue, defaulting to the project whose scope holds the ref, else `default: true`), and its issue link, status moves and `pr open` / ship updates go to that project's tracker. `config --check` names invalid projects; `connect` checks each project's tracker; `config` and `setup` keep `projects:` when they rewrite the file. A machine with no projects, and a workspace with no `project:`, behave as before.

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

### Patch Changes

- 65e5b8f: SW-98: the CLI README and `main.ts` header no longer say Werkmeister runs "up to 12" features. Twelve is the default for `feature_slots.count` in `ports.yaml`, not a limit. How many features you can run at once depends on how many services each one runs locally and how much RAM you have.

## 0.38.0

### Minor Changes

- 9cf2281: SW-99: the `install-workspace-dashboard` skill is gone, along with the live-artifact build of the workspace dashboard (`workspace-list.artifact.html`). The workspaces UI is unchanged on the other surfaces: the localhost dashboard (`open-workspaces-ui`), the Claude Code mod and the Claude Desktop MCP App. If you installed that artifact, delete it and use the Desktop MCP App or the localhost dashboard instead.

## 0.37.1

### Patch Changes

- 5b37069: SW-100: Caddy starts on a fresh clone, a git worktree or an npm install. The generated `features.json` was file-bound inside the read-only `proxy/ui` mount, so Docker needed a gitignored `apps/cli/infra/proxy/ui/features.json` to exist as the mountpoint, and only old checkouts with a stale copy had one. It now mounts at `/srv/features.json`, and the Caddyfile's `/__werkmeister/features.json` handle serves it from there. The next `connect` / `up infra` regenerates the Caddyfile and recreates Caddy on the new mount. A leftover `apps/cli/infra/proxy/ui/features.json` in an old checkout is no longer read and can be deleted.

## 0.37.0

### Minor Changes

- fa98c10: SW-95: the shared-infra stack no longer says "sandbox". The compose project is `w9r-infra`, the containers are `w9r-caddy` and `w9r-k8s-forwards`, and Caddy's volumes are `w9r-infra_caddy-data` / `w9r-infra_caddy-config`. The dashboard's Jaeger and RedisInsight links point at `*.w9r-infra.orb.local`. On a machine still running the old `sandbox-infra` stack, the next `connect` / `up infra` takes it down first (its containers hold the names and ports 80/443 the new one needs) and then starts the renamed stack, so the proxy restarts once. `down infra` takes the old stack down too. Its volumes are kept unless you pass `--volumes`. Leftover `sandbox-infra_*` volumes can go with `docker volume rm`. An opted-in RedisInsight starts with empty settings, because its volume moves to the new project. Caddy's data is safe to lose: certs are bind-mounted from `certs_dir`.

## 0.36.2

### Patch Changes

- e98ce4c: In a checkout, `werkmeister mcp` now runs `apps/werkmeister-mcp/dist/main.js`. The wrapper still pointed at the MCP app's pre-rename folder. On a fresh clone that fell through to the bundled `dist/mcp.js`, but a checkout that still held an old untracked build under the pre-rename name ran that stale build, which crashed on `werkmeister-core/config` and left the werkmeister plugin's MCP server unable to connect.

## 0.36.1

### Patch Changes

- 67637e6: SW-97: `werkmeister migrate` no longer tells the person to run an `infra` subcommand, which doesn't exist. The refusal while shared infra is running now names `werkmeister down infra`, and the success message names `werkmeister connect`. A new test fails the build if any backticked `werkmeister …` command in migrate's messages isn't a registered CLI command.

## 0.36.0

### Minor Changes

- 7fa838e: SW-93: the Docker-side names and default domains no longer say "sandbox". New containers carry `com.werkmeister.*` labels, compose projects and per-feature networks are `werkmeister-<feature>`, features join the `werkmeister-shared` network, the built-in build caches live in `werkmeister-<key>` volumes, and the sandbox repo's setup service is `werkmeister-install`. A workspace brought up before this keeps running under its old `sandbox-<feature>` project and `com.sandbox.local.*` labels: slots, `status`, `stop`, `restart`, `logs`, the VS Code tree and the idle reaper all still find it, and its next `up` takes the old project down (keeping its node_modules volumes) before starting the new one. `down` and `close-out` remove both. Caddy and k8s-forwards join both shared networks, and `cache prune` also reaches a leftover `sandbox-<key>` volume. A fragment still naming its setup `sandbox-install` gets the renamed startup script. The default `local_domain`/`remote_domain` are now `local.werkmeister.io`/`remote.werkmeister.io`; a machine whose `config.yaml` sets them (every `setup` run writes them) keeps its own. The X-Feature cookie, the `connect` tool links and the docs-site's allowed hosts (a new `{{local_domain}}` registry placeholder) follow the configured domain instead of a hard-coded `local.sandbox.com`. SW-11 removes the old-name fallbacks.
- 9dfc1cc: SW-92: `werkmeister migrate` moves `~/.sandbox` to `~/.werkmeister` and repoints every file that carries the old path: `config.yaml` values, `env.sh`, the `~/.zshenv` block, `services.yaml`, the pr-watch launchd agent (or crontab line) and each workspace's compose file. It refuses while a container that mounts the old home, or any workspace container, is running. A second run changes nothing. `--workspaces` also renames each workspace's `.sandbox/` to `.werkmeister/`, and `--check` reports without writing. Registry sync, `detect` and the pre-PR gate now read `<repo>/.werkmeister/services.yaml` first and fall back to `<repo>/.sandbox/services.yaml`. `detect` writes new fragments under `.werkmeister/`. Fragments can use `{{werkmeister_home}}` for the tool's home folder. This repo's fragment moved to `.werkmeister/services.yaml` and uses it, so **pull and rebuild the CLI before the next `registry sync`**: an older build skips the moved fragment. Docs, help text and generated text now say `~/.werkmeister`, with `~/.sandbox` named only as the legacy name.

### Patch Changes

- 416ae44: A merge to main that changes only docs (`.md` files, or the docs-site app) now deploys werkmeister.io in the same CI run instead of waiting for the next package release (SW-96).

## 0.35.5

### Patch Changes

- 4250538: Close-out's handoff no longer commits untracked files (SW-91). It commits tracked changes only. Untracked files that `.gitignore` misses, such as a container's build cache, are saved to `handoff/<workspace>/<repo>.tgz` in the werkmeister home (`~/.werkmeister`, or `~/.sandbox` on an older machine) instead of being pushed. The close-out output shows each handoff commit's `--stat` and lists the files it kept. `close-out --abandon` no longer pushes a code branch that has no commits of its own; it saves the handoff commit as a `.patch` beside the tarball.

## 0.35.4

### Patch Changes

- 8dd972e: SW-90: `close-out` is safe when two runs overlap. `closeOut` takes a per-workspace lock, so a second run says `close-out of '<name>' is already running` right away. A run that finds the folder already gone, at the start or by the `closeout.md` write, says the workspace is already closed out instead of throwing ENOENT. `sandbox close-out` without `--yes` and without a terminal refuses at once ("needs --yes when not run from a terminal"). Before, it read an empty stdin and exited 130 after the prompt with no message. Any no-TTY prompt that runs out of input now says so before it exits.

## 0.35.3

### Patch Changes

- d0ca61b: The docs site is served at https://werkmeister.io instead of https://jbbz-sandbox.github.io/werkmeister/ (SW-88).

## 0.35.2

### Patch Changes

- 79953d8: Re-running the `docs-deploy` CI job no longer fails with "Multiple artifacts named "github-pages"": each attempt uploads the site under its own artifact name (SW-80).

## 0.35.1

### Patch Changes

- 6a5beae: SW-81: a hidden `werkmeister __reference` prints the commands and options as JSON. `pnpm run docs:gen` builds the users-guide command list from it, and `docs:check` reads it for the flag check.
- ac8bdaa: The public docs now build as a VitePress site (`apps/docs-site`) from the docs where they live, and deploy to GitHub Pages at https://jbbz-sandbox.github.io/werkmeister/ when a release publishes (SW-80). A broken doc link fails the site build. The README links to the site, explains `demo-services`, and `docs/jira-rest-setup.md` reads as a how-to.

## 0.35.0

## 0.34.0

### Minor Changes

- 8c99ce9: Remove the SW-9 plugin-rename compatibility shims (SW-23). The old plugin path plugins/sandbox-tools, the link that let `CLAUDE_CODE_PLUGIN_DIRS` installs keep loading the plugin under its old path, is gone: point the setting at `.../plugins/werkmeister`. Generated permission rules no longer allow or deny the `mcp__plugin_sandbox-tools_sandbox-workspace__` prefix, and existing workspaces drop those rules on their next refresh. `.mcp.json` generation no longer deletes a leftover `sandbox` MCP entry from before the rename: remove it by hand if it is still there. `w9r setup` still retires an old `sandbox-tools@sandbox` install. The dashboard's old sandbox-connect tool was already renamed `connect` in SW-48 (0.21.0), so no new Cowork reinstall is needed; an artifact installed before 0.21 still calls the old name and needs `werkmeister:install-workspace-dashboard` run again.

### Patch Changes

- 20dea5d: `sandbox-install` installs again when a workspace is re-created under the same feature name on its kept `node-modules` volume (SW-85). Each package's own `node_modules` lives in the worktree, not the volume, so the SW-33 skip now needs a second copy of its stamp in the worktree (`.turbo/.sandbox-install-hash`) to match as well. A re-created worktree, or a dropped volume, reinstalls; the build no longer fails on missing per-package deps, and `down -v` is no longer needed first. With both intact and the lockfile unchanged the install is still skipped. Each existing workspace reinstalls once on its first up after this change.

## 0.33.2

### Patch Changes

- 2922867: `werkmeister status`, the Workspaces pane and the dashboard show a stopped k8s-forwards container as neutral ("stopped — not needed by any running workspace") when no running workspace has a cluster-backed local service. Since SW-42 `up` starts the forwarder only for such workspaces, so on a werkmeister-only machine it is stopped by design. While a running workspace needs it, a stopped forwarder still shows red with the `docker restart sandbox-k8s-forwards` hint. `k8s-forwards-status` gains a `stopped` flag, and the infra tally leaves out a forwarder nothing needs, so infra no longer reads partial.

## 0.33.1

### Patch Changes

- d0367df: `werkmeister issue create` and `issue update --comment` convert Markdown to Jira wiki markup before sending it through Jira REST, so headings, lists, bold, code spans, fenced blocks and links render in Jira. Before, `## Ask` turned into a numbered list and `**bold**` stayed literal.

## 0.33.0

### Minor Changes

- cc233dc: Breaking for Node 20 and 21 (SW-77). The supported minimum is now Node 22: `engines` says `>=22` (Node 20 has been EOL since 2026-04), the bundles target `node22`, and a feature container with no `image:` defaults to `node:22` instead of `node:20.16.0`. Set `image:` in `services.yaml` to keep a different one. Upgrade the Node that runs the CLI to 22 or later (`brew upgrade node`, or `nvm install 22`).

## 0.32.0

### Minor Changes

- d2c85d1: Graduation works in icm workspaces (SW-72). Each context strategy now supplies its own decisions. In icm they are the `status: decided` sections of `stages/*/output/*.md`, one per heading, with id `stages/<stage>/output/<file>.md#<heading-slug>`. `werkmeister notes graduate`, the `werkmeister down` offer and the MCP `notes` `graduate` action scaffold them through the same `graduateNote` path jit uses. Their `graduating → graduated` state is kept in `.werkmeister/graduations.yml`, so the stage outputs are never rewritten. MCP `notes` `list` also returns the open `decisions`. jit is unchanged. The not-in-workspace error no longer names the old `.sandbox/` directory.
- 2d15fc3: Redis Insight and Jaeger no longer start with shared infra (SW-76). Redis Insight is SSPL-1.0, so it shouldn't start for everyone, and nothing in Werkmeister sends traces to Jaeger. To turn either or both back on, add their profiles to `~/.werkmeister/config.yaml` and run `werkmeister connect`:

  ```yaml
  infra:
    profiles: [redisinsight, jaeger]
  ```

  `COMPOSE_PROFILES=redisinsight werkmeister connect` works for a one-off. Containers already running from an earlier release stay up until `werkmeister down infra`, which now removes the opt-in ones too.

### Patch Changes

- ffb7834: Stop shipping `infra/compose/scripts/otel-init.bundle.js`, a 2.6 MB third-party bundle with no source or licence texts that nothing referenced.
- 3de3fbb: PR rules: squash is the default merge; a PR whose commit SHAs must survive (e.g. a `.git-blame-ignore-revs` entry) asks for a merge commit at the top of its body. `pr open` warns when the branch adds a blame-ignore SHA.
- 8925442: SW-73: `@anthropic-ai/claude-agent-sdk` is now an optional dependency. `detect --assist` prints the install command when it is missing instead of a module-resolution error.

## 0.31.0

### Minor Changes

- d3b4324: Breaking for workspaces of the werkmeister repo itself (SW-30). Its directories now match their package names (`apps/werkmeister-mcp`, `apps/werkmeister-dashboard`, `packages/werkmeister-core`, `packages/werkmeister-ui`, `packages/werkmeister-vscode`), and the services in its registry fragment follow. `sandbox-core` is now `werkmeister-core`, `sandbox-dashboard` is `werkmeister-dashboard`, and `vscode-plugin` is `werkmeister-vscode`, so containers are named `<feature>-werkmeister-core` and so on. `cli` and `apps/cli` are unchanged, so the global link and `sandbox_root` still work. There is no alias for the old ids. To migrate a workspace:

  - Run `werkmeister down <feature>` before you pull this release. If you've already pulled it, remove the leftover `<feature>-sandbox-core`, `-sandbox-dashboard` and `-vscode-plugin` containers with `docker rm -f`.
  - Run `werkmeister registry sync` from the updated main checkout. Then rename those three keys in `services.local.yaml` (in `~/.werkmeister/`, or `~/.sandbox/` on older machines) and in any `services:` list or `--services` value that names them.
  - The dashboard's host is now `werkmeister-dashboard.local.sandbox.com`. Run `werkmeister setup` from the main checkout to add it to `/etc/hosts`.
  - In a checkout, run `pnpm install` after pulling, so the workspace links follow the moved directories.

## 0.30.0

### Minor Changes

- 62e969a: Pause and Resume a workspace (SW-70). `werkmeister pause` and the `pause` MCP tool freeze the workspace's running containers (`docker pause`, `-sandbox-install` included) and hold its Claude session: while `.werkmeister/paused.json` exists, the agent-state hook ends the turn at the next tool call and blocks new prompts. `werkmeister resume` and `resume` thaw exactly those containers, starting any stopped meanwhile, release the session and, when Pause cut a working turn, tell it to continue: headless through claude-send, a Desktop session through the Workspaces pane. Every card, `status` and `check-in` show `paused`, and a paused workspace is never a check-in candidate. `up` and `restart` refuse while paused; `down` ends the pause. The card bar on a running workspace is now `■ Stop · ⏸ Pause` with `↻ Restart` in ⋯; VS Code's Stop icon is now a square.

## 0.29.0

### Minor Changes

- ca07746: Build and package caches are registry data (SW-69). A `caches:` entry gives a cache's container path, the env that points the tool at it, the lockfiles that attach it and an age or prune rule; `turbo` and `pnpm-store` are built in, and a repo can add its own. `up` creates only the shared volumes a workspace mounts, `werkmeister status` lists each cache's size and age, and `werkmeister cache prune [name]` (`--reset`, `--dry-run`, `--force`) clears them. The turbo cache moves from `~/.sandbox/cache/turbo` to the shared `sandbox-turbo` volume.

## 0.28.1

## 0.28.0

### Minor Changes

- 29bce79: The plugin's skills no longer need Python. `sandbox starting-prompt` prints the enclosing workspace's `starting_prompt` (exit 1: no `workspace.yml` found, 2: none set; `--start <dir>` to search from elsewhere) and replaces the starting-prompt skill's `get_prompt.py`. `sandbox test <feature> --scaffold` writes `playwright.config.ts` and `<feature>.spec.ts` into the workspace if missing and installs the pinned `@playwright/test`, replacing the feature-test skill's `setup_feature.py`; `--workspace` and `--base-url` carry over. Both reuse the CLI's own config, ingress and slot lookups, so the Playwright version and ingress host no longer have a second copy to keep in step.

### Patch Changes

- 803e5ca: Autonomous workspaces now allow and deny `werkmeister …` and `w9r …` commands the same as `sandbox …`. The rules were written only for the deprecated `sandbox` launcher, and a permission rule is a literal prefix, so a run calling `werkmeister up` stalled waiting for approval while `werkmeister down` slipped past the deny list. The MCP deny list no longer names `remove-workspace`, which the server dropped in #160. Rerun `init-workspace` (or `werkmeister up`) in an autonomous workspace to pick up the new rules.
- a635b75: The Workspaces pane finds `werkmeister-core` when the CLI is installed with `pnpm link --global`. pnpm's global bin is a shell shim outside the package, so the pane failed with `Cannot find module 'sandbox-core'`; it now also looks under pnpm's global folder, and the error names `WERKMEISTER_CORE_PATH` when neither works.

## 0.27.0

### Minor Changes

- bb226da: A services-registry `extra_volumes` entry can now name one Docker volume that every feature shares: write it with a leading `^` (`^sandbox-pnpm-store:/pnpm-store`). Each feature's compose mounts it unprefixed and declares it `external`, and `sandbox up` creates it if it is missing, so a package-manager store or cache is warm in every workspace. No feature's `down --volumes`, close-out or `clean` removes it; drop it with `docker volume rm <name>`. Bare names stay per-feature (`<feature>-<name>`).

## 0.26.1

### Patch Changes

- bd3169e: Workspaces' generated Claude Code permissions now allow pnpm's build and test commands (`pnpm install --frozen-lockfile`, `pnpm run`, `pnpm test`, `pnpm exec`, `pnpm turbo`) and deny `pnpm publish`, `pnpm link` and global pnpm installs, as they already did for npm. The werkmeister repo itself now builds with pnpm; installing the CLI (`npx werkmeister setup`, `npm install -g werkmeister`) is unchanged.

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

### Patch Changes

- 8fc75de: `werkmeister connect` works with Docker Compose v5. Compose now builds through `buildx bake`, which refused the k8s-forwards image's `corp-ca.crt` secret because it sat outside the directory compose ran from. Shared-infra compose commands now run from the config directory that holds the secret (`~/.werkmeister`, or `~/.sandbox` on older setups). When shared infra fails to start, `connect` now says so and exits 1, instead of printing "All 1 services healthy" for the containers that happened to exist.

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

### Patch Changes

- 3fef796: A workspace card waiting on an `AskUserQuestion` now shows the question itself instead of "Claude needs your permission to use AskUserQuestion".
- ca11609: Workspace cards no longer read Done when a Claude Desktop run is waiting on you. The agent-state hook now records a `wrap_up` box's question as needs-you, even when the closing message after it asks nothing.

## 0.24.0

### Minor Changes

- 61780d5: Per-workspace container vitals (SW-41). `sandbox status`, the Workspaces pane and the VS Code tree show each workspace's CPU and memory (one stats sweep, every 30 s in the pane and the tree), when its containers started and by what (`up`, `gate`, `restart` or `person`, from `.werkmeister/starts.json`), and a crash-looping container as an error with its last log line, within one 5 s poll. The pane and the tree also show a host line: load average and the total CPU of feature containers. Core: `WorkspaceStatus` gains `started` and `crashLoops`, `sandbox status --json` gains `host` and per-feature `cpu_percent`, `mem_mib`, `started_at`, `started_by` and `crash_loops`, and new `getWorkspaceResources()`.

### Patch Changes

- 138b15e: Create form (SW-51): Work type and Workflow are preselected on every GUI, labels drop the terminal hints ("blank to skip", "Enter for default") and follow docs/ui-spec.md, VS Code's New Workspace runs the wizard from the workspaces root instead of ~, and the terminal wizard requires at least one service or repo.

## 0.23.0

### Patch Changes

- f9017c7: The dashboard, the Cowork artifact and the MCP App show the handoff workspace card, rebuilt in React in `werkmeister-ui` (SW-53). Each workspace is one always-expanded card: the agent chip (solid amber only for `● Needs you`, with the last question), the work type and task title, the issue, then Containers, PRs (state badge, dashed for Draft, and CI), Workflow (stage pips or the lifecycle step) and Agent rows. The action bar shows the primary action and two secondaries; the rest are in `⋯`, which also opens Chat, Usage and Logs. Close out and `✕ Abandon…` confirm inline in the footer, and Abandon needs a reason; "Click again to confirm" is gone. The page gains a loading skeleton, a restyled top bar, a Needs-you filter and a legend. The new tokens (`tokens.css`, light and dark) replace the old palette, with Barlow and IBM Plex Mono inlined as woff2, so no font is fetched.

  `listWorkspaces()` (and the `list-workspaces` tool) adds `task`, `workType` and `lifecycle` to each workspace. `RepoPr` adds `draft`, and `workspace-prs` now declares `ci`, `failingChecks` and `draft`. The `logs` tool returns its lines as `output` in its structured content too.

- 66fcf67: Ship `LICENSE`, `NOTICE` and `THIRD-PARTY-LICENSES.txt` (the licence text of every package bundled into `dist/`) in the published package. The licence of every npm dependency is now checked against an allowlist in CI (`npm run licenses`); the full inventory is `docs/third-party.md`.

## 0.22.0

### Patch Changes

- a60c9dd: `overrides.issue_progress_status` now sets the status `issue start` moves the issue to, like `issue_review_status` and `issue_done_status` (`issue_statuses.in_progress` still wins). The workspace and sb-pr skills describe the full To Do → In Progress → In Review → Done flow.
- b1e4679: The sandbox repo's containers now share one turbo build cache at `~/.sandbox/cache/turbo` (`TURBO_CACHE_DIR`), so a commit any workspace has built restores in about a second in every install and gate run. Before, the cache sat in the main checkout's `.turbo` and the install container missed it. `TURBO_CACHE_MAX_AGE=14d` bounds the cache, and installs build one at a time so concurrent writers can't collide. Run `werkmeister registry` to pick up the new settings. The old `~/repos/sandbox/.turbo` can be deleted by hand.
- 3f0542a: `stop` and `restart` for a feature, for infra and for Caddy now go through the Docker Engine API instead of `docker compose stop`/`restart`. Containers are handled in `depends_on` order: dependents stop first, and dependencies start first. `restart` no longer re-runs a finished setup container. A failure names the container and the daemon's message. `composeStop`, `composeRestart` and `stopCaddy` are now async (SW-60).
- 95598c3: `werkmeister logs`, the MCP `logs` tool and the VS Code logs pane read container logs from the Docker Engine API instead of running `docker compose logs` (SW-61). The output is the same: compose's `name | ` prefix, coloured per service, coloured only onto a terminal for the CLI and always in the pane. An unknown service prints `no such service: <name>`. A followed tail now picks up containers that start or restart after it began. The VS Code pane no longer needs `docker` on PATH, so it works from a VS Code launched from the Dock. `composeLogsStream` returns a `{ stop(), done }` handle instead of a `ChildProcess`, and loses its `env` parameter; `composeLogsArgs` is gone.

## 0.21.0

### Minor Changes

- eb040c0: `werkmeister pr gate` starts one container for a touched repo that has none running, runs the tests through it, and stops it again, pass or fail. Containers that were already running are left alone. compose.yml now also lists the checked-out repos' other services behind the `on-demand` profile, which a plain `up` skips. `stop` and `down` include that profile. The gate's baseline check covers only api/web services. A workspace no longer needs every service listed to pass the gate (SW-34).
- 5f85354: Agent state tells Done, Needs you and Working apart (SW-46). Every workspace now gets a `werkmeister hooks agent-state` hook on UserPromptSubmit, PreToolUse, PostToolUse, Notification, Stop and SessionEnd. The hook records `{state, at, question?}` in `.werkmeister/agent-state.json`. `getWorkspaceStatuses()` returns `claude.agent` (`working` · `needs-you` · `done` · `idle`), `claude.at` and `claude.question` in place of `claude.waiting`, and falls back to the transcript tail when a workspace has no state file yet. Existing workspaces pick up the hooks on their next `werkmeister up`. The workspaces pane and the dashboard show `◌ Working`, `● Needs you` and `✓ Done`, so a finished run no longer reads "waiting for you".

## 0.20.0

### Minor Changes

- 002e00f: Every generated workspace container gets a CPU limit (`cpus` 1.0, 2.0 for setup services such as sandbox-install), overridable per service, setup service or `extra_services` entry with `cpus:` in services.yaml. `werkmeister stats` and `werkmeister optimize` show each container's CPU limit (SW-40).
- a0bc792: One MCP server (SW-48). `werkmeister mcp` now serves every tool, including the dashboard's, over stdio and over HTTP on :3002, with one name per verb and no aliases. The plugin's server is `werkmeister` (tools `mcp__plugin_werkmeister_werkmeister__*`), not `workspaces`. Renamed: `workspace-status` → `status`, `workspace-action` → `up` / `stop` / `restart` / `down`, `sandbox-connect` → `connect`, `open` → `open-feature`, `remove` → `remove-service`, the `workspace` form tool → `create-workspace-form`. Workspace-scoped tools take one `workspace` argument (directory or feature name) in place of `name` / `feature`. `werkmeister dashboard` now runs the localhost browser dashboard and no longer serves MCP. Update a Claude Desktop entry to `{ "werkmeister": { "command": "werkmeister", "args": ["mcp"] } }`.

### Patch Changes

- 3c922d4: `werkmeister status` and the infra, k8s-forwards and Caddy health checks read containers from the Docker Engine API by compose label instead of shelling out to `docker compose ps` (SW-59). `status` no longer prints a `Running: docker compose … ps` line per feature, so `status --json` is valid JSON again, and it no longer generates the k8s-forwards override as a side effect.
- 012322f: A service in `services.yaml` can set `dockerfile:` to build its image from a Dockerfile in its `path` (tagged `image:`), instead of only pulling a prebuilt one. The sandbox repo's `vscode-plugin` service uses it to bake in xvfb and Electron's libraries, so `npm run test:integration` runs in a fresh container (SW-62).

## 0.19.0

### Minor Changes

- 1e7d8a7: `werkmeister setup` offers to schedule `werkmeister pr watch` every 10 minutes (launchd on macOS, crontab elsewhere); `werkmeister pr watch --install` / `--uninstall` add or remove it. Logs go to `~/.werkmeister/pr-watch.log` (SW-14).

## 0.18.0

### Patch Changes

- bd22bce: The Workspaces pane and the VS Code tree no longer show an intercept control on local-only services such as CLIs and libraries, which Telepresence can never intercept. `sandbox status --intercepts --json` has a new `remote_services` list, present whether or not Telepresence is available, naming the registry services that have `k8s_deployment`, `k8s_namespace` and `k8s_port`. Remote services keep every state they had, including a disabled control when `k8s_port_name` is missing.
- bfd0e9d: Minify the published CLI bundle (`minify: true`, `keepNames: true`) so the package is smaller and loads faster. Function and class names stay in stack traces, third-party license notices stay in the bundle, and `.map` files stay out of the package (SW-58).
- 9420fd0: The built-in compose fallback now names feature containers `<feature>-<svc>`, as the template does, instead of `sandbox-<feature>-<svc>`. Both paths and the PR gate's container lookup share one `containerOf(feature, svc)`, so a workspace generated through the fallback has containers the gate, restart lines and allow rules can find.

## 0.17.1

### Patch Changes

- caca3dc: Adopt the Apache License 2.0 (SW-17): add `LICENSE` and `NOTICE`, and set `"license": "Apache-2.0"` in every package manifest. No behavior change.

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
- fae86b3: The sandbox repo's `sandbox-install` setup service no longer reinstalls and rebuilds on every `up` (SW-33). It skips `npm ci` while the lockfile and Node major version match a stamp in the node_modules volume. The stamp is written only after a successful install, so a failed one retries. The service now mounts `~/repos` with `safe.directory`, so turbo restores the build from the main checkout's shared cache. At most `SANDBOX_INSTALL_SLOTS` (default 2) installs run at once host-wide, queued through `~/.sandbox/locks`. Run `werkmeister registry` after upgrading to pick up the new command; until then the old one runs unchanged.
- 65ff7f9: `werkmeister up` no longer fails when the kube context exists but its cluster is switched off. The k8s port-forwards are skipped with a warning when the API server doesn't answer, so features that need nothing from the cluster come up normally (SW-28).

## 0.15.0

### Minor Changes

- f85e6af: Rename the Claude Code plugin `sandbox-tools` to `werkmeister` and its marketplace `sandbox` to `werkmeister` (install id `werkmeister@werkmeister`). The seven `sandbox-*` skills drop the prefix (`/werkmeister:diagnose`, `:workspace`, `:feature-test`, `:status`, `:caddy-reload`, `:routing-test`, `:starting-prompt`). The plugin's MCP server `sandbox-workspace` is now `workspaces` and runs `w9r dashboard`, so its tools are `mcp__plugin_werkmeister_workspaces__*`. The headless registry server `sandbox` is now `werkmeister`, and its tools drop the prefix (`sandbox-up` is `up`, `sandbox-status` is `status`, `sandbox-workspace` is `workspace`, and so on). The dashboard's `sandbox-connect` tool keeps its name.

  An existing install does not move by itself. Run `w9r setup`: it installs the new plugin, then removes `sandbox-tools@sandbox` and the `sandbox` marketplace (`w9r setup --check` flags the old one). `plugins/sandbox-tools` stays as a link to the new directory for one release, and generated permission rules allow both the old and new tool prefixes for one release. Manual steps, including Claude Desktop, are in `plugins/werkmeister/README.md`.

## 0.14.1

### Patch Changes

- 186e6d3: Renamed the internal workspace packages to match the CLI (SW-6): `sandbox-core` is now `werkmeister-core`, `sandbox-mcp` is `werkmeister-mcp`, `sandbox-workspace-mcp-app` is `werkmeister-dashboard`, the root `sandbox` is `werkmeister-monorepo`, and `vscode-plugin` is `werkmeister-vscode`. None is published, and the CLI bundles the core library, so the CLI's behaviour is unchanged. Directories, registry service names and container names keep their old names.

  The VS Code extension id follows its package name: `jbbz.vscode-plugin` is now `jbbz.werkmeister-vscode`. `sandbox setup` looks for the new id, so a machine with the old extension installed gets the new one installed beside it. Uninstall `jbbz.vscode-plugin` by hand.

## 0.14.0

### Minor Changes

- 6ff0f46: The Caddy feature selector is now served at `/__werkmeister` (SW-8). `/__sandbox` keeps working as an identical, deprecated alias until SW-11 removes it. The `X-Feature` cookie and header are unchanged.
- 8399b4d: Workspaces pane: each running service shows its Telepresence intercept state and an Intercept / Leave toggle (confirm on start). `sandbox status --intercepts --json` now returns an empty `intercepts` list when telepresence is unavailable.
- 99f1477: Renamed the CLI package (formerly `sandbox-cli` under the `@jbbz-sandbox` scope) to the unscoped `werkmeister` (SW-5). It ships two bins, `werkmeister` and `w9r`. The old `sandbox` bin still works but is deprecated: it prints a one-line notice on stderr, then runs as before. It will be removed in SW-11.

  To migrate, uninstall the old scoped package globally, then run `npm install -g werkmeister`.

- 1c3f210: Sandbox-tool issues can go to Jira: set `overrides.sandbox_issues_project` (e.g. `SW`) under `issue_tracker: jira` and the generated issues guide routes them, and the search step, to that project instead of GitHub (unset keeps GitHub). New `sandbox issue create --project <KEY> --type bug|feature|task --title ... --body-file ...` files a Jira issue over REST and prints its URL; a project without the mapped type (Bug) gets a Task labelled with it. The guide's app-code row under Jira now uses it too. Jira REST errors now include Jira's reason.
- 7e0a144: Werkmeister rename, config side (SW-7): the tool now reads `~/.werkmeister` and each workspace's `.werkmeister/` first, falling back to `~/.sandbox` and `.sandbox/` when the new directory is missing. Nothing is moved, so existing installs and workspaces keep working unchanged. A fresh machine gets `~/.werkmeister`, and a new workspace gets `.werkmeister/`, along with generated docs that name it. Every `SANDBOX_*` variable the tool reads now also accepts a `WERKMEISTER_*` name, which wins when both are set. The names the tool exports (env.sh, compose and container env, `.env`, the generated MCP config) stay `SANDBOX_*` for now. The VS Code extension's `sandbox.root`/`sandbox.binPath` settings are now applied as `WERKMEISTER_ROOT`/`WERKMEISTER_BIN`, so they still beat an inherited env var.

### Patch Changes

- 99a2303: `sandbox pr open` no longer moves the issue to a hardcoded "In Development". It moves it to `overrides.issue_review_status` from `~/.sandbox/config.yaml`, defaulting to "In Review", which matches the usual To Do → In Progress → In Review → Done workflow. On GitHub, the label of that name is added as before.
- 3fc83a3: The CLI is now published to npmjs.com as `werkmeister` instead of GitHub Packages. Install with `npx werkmeister setup` or `npm install -g werkmeister`, with no registry or token setup. Releases publish through npm trusted publishing from GitHub Actions, so no npm token is stored.
- acf3e20: The GitHub repository is now `jbbz-sandbox/werkmeister` (SW-10). The package's repository URL, the sandbox-tool issue repo in generated issue-filing guides, the plugin marketplace source written by `setup`, the schema `$id`s and the docs all point there. GitHub redirects the old `jbbz-sandbox/sandbox` URLs, so existing clones and links keep working.

## 0.13.0

## 0.12.0

### Minor Changes

- e12539a: PR callbacks (#236): `sandbox pr open` records the Claude Code session that opened each PR (`session`, plus `host_session` in the desktop app), and that session is told once when the PR merges, ships or closes. Desktop sessions are reached through the app by the sandbox-tools mod, which checks every 10 minutes; terminal sessions are resumed headlessly by the new `sandbox pr watch` (run it from cron). It never merges or closes out.
- 7963500: Workspaces take an opt-in `auto_stop` (#231): `--auto-stop` on `sandbox workspace` / `sandbox init-workspace`, `SANDBOX_AUTO_STOP`, `auto_stop: true` in `workspace.yml`, or the create form's checkbox. It writes a managed SessionEnd hook to the workspace's `.claude/settings.json` (hand-added hooks are kept; turning it off removes only sandbox's entry) that runs the new `sandbox stop --if-idle`: when the session ends and no other Claude session is open in the workspace, the workspace's own feature containers stop in the background, keeping the slot and volumes so `sandbox up` resumes fast. It never stops shared infra, prints nothing and always exits 0. `sandbox-context.md` says so in Container Lifecycle while it is on. Workspaces without `auto_stop` behave as before.

### Patch Changes

- 9a3e19a: Workspace `docker compose` calls now pass `-p sandbox-<feature>` (#225). Running `sandbox workspace` inside another workspace's container no longer builds the new workspace's images under the caller's `COMPOSE_PROJECT_NAME`, so the caller's containers are no longer recreated or removed and the new containers carry their own project label. Covers the init build, every `compose.ts` lifecycle/logs call, and the VS Code log tail (#198 fixed the same leak for infra only).

## 0.11.0

### Minor Changes

- 0f2892d: Workspaces now get `compose.yml`, the Compose v2 preferred name, instead of `docker-compose.yml` (#224). An existing workspace's file is renamed on the next `sandbox init-workspace` or `sandbox up`; until then `down`, `logs` and `close-out` still read `docker-compose.yml`, so a running stack is never orphaned (Compose keys it by project `name:`, which is unchanged).
- 21c5815: Workspaces take an optional `model` (#233): `--model <alias|id>` on `sandbox workspace` / `sandbox init-workspace`, `SANDBOX_MODEL`, `model:` in `workspace.yml`, or the create form's new field. It is written to the workspace's `.claude/settings.json` (a model set there by hand is never overwritten, and clearing `model` removes only the value sandbox wrote), passed as `--model` by `claude-send` and `claude-resume`, and returned by `list-workspaces` / `workspace-status`. Workspaces without a model behave as before.

## 0.10.1

## 0.10.0

### Minor Changes

- 93adb9a: Close-out is the one end-of-workspace verb (#160). `sandbox close-out <ws> --abandon "<reason>"` ends a workspace whose work won't ship: it records the reason, leaves the issue, pushes every branch and keeps them, then removes the workspace. Both outcomes list terminal Claude sessions still open in the workspace. The pane shows one end button per card: ✓ Close out once shipped, otherwise ✕ Abandon… with a reason field. After a close-out, the pane and the `close-out` MCP tool archive the workspace's desktop sessions. The `remove-workspace` MCP tool, the pane's ✕ Remove and VS Code's Remove Workspace are gone; VS Code has Close Out Workspace. `sandbox remove-workspace` still works for one release but prints a deprecation notice.

  `closeOut(name, opts, deps)` now takes `{ abandon }` as its second argument, and `deps` moves to the third.

## 0.9.1

## 0.9.0

### Minor Changes

- 5d23026: `sandbox pr gate`: a repo's registry `repo:` block can list `no_service_paths` (e.g. `docs`, `.changeset`, `README.md`); changes under them touch no service, so a docs-only PR no longer needs `skip_tests` for every service. The sandbox repo declares `docs`, `.changeset`, `.gitignore` and `README.md`.
- 547a405: `sandbox pr adopt <pr-number|url> [repo]` closes out a workspace whose fix landed somewhere else. It writes the PR file from `gh pr view` and records its status, so a merged PR is promoted to `shipped` with its release tag. `sandbox pr adopt --no-pr "<reason>"` covers a fix that is already on base with no PR: it writes a `closed` PR file with the reason. Close-out doesn't delete an adopted PR's branch. A PR file whose frontmatter isn't valid YAML now reports the parser's error.

### Patch Changes

- 80063a1: An `autonomous` workspace's allow list now includes `claude plugin validate` and `claude plugin test`, so a headless run can check a plugin's pane tests itself. A blanket `claude plugin:*` rule is still not granted, since it would also allow installing and uninstalling plugins.
- 59c0926: `sandbox workspace` without `--context-strategy` (and every other non-interactive create: MCP, dashboard) now writes `context_strategy: icm` to the new `workspace.yml` instead of leaving the key out, which read as `jit`. Existing workspaces without the key still read as `jit`.
- 33c365e: A CLI linked from a checkout now warns on stderr when its `dist` bundle was built from a different commit than the checkout's `HEAD`. The warning names both SHAs and the rebuild command. Published installs and `sandbox hooks` skip the check.

## 0.8.0

### Minor Changes

- a05691d: New workspace input `autonomous` (`--autonomous`, `SANDBOX_AUTONOMOUS`, `autonomous: true` in `workspace.yml`, or a checkbox in the create form, the terminal wizard and the `/workspaces` pane; off by default). When it is on, an icm workspace runs from stage 01 to `sandbox pr open` with no human check. Each stage contract ends in a `## Self-check`, the agent sets its own PR file to `approved` and records its decisions under `## Recommendations for reviewer`, and `CLAUDE.md` lists only three stop points: the PR URL, a question only a person can answer, or a gate failure outside the issue's scope. For both strategies, `.claude/settings.json` gets the Bash allow rules a headless `claude-send` session needs (`git`, `sandbox`, `docker`, `gh`, `node`, `npm`, `npx`, `python3`, read-only utilities) and the sandbox-workspace MCP server. These rules are recorded in `.sandbox/claude-permissions.json`, so turning `autonomous` off removes them. The PR guard still blocks `gh pr create`, and `sandbox pr gate` still applies. (#175)
- 2a12a15: New workspaces default to `context_strategy: icm`. The wizard, browser form and `sandbox workspace` / `init-workspace` without `--context-strategy` now pick `icm`; pass `--context-strategy jit` for the JIT layer. A `workspace.yml` that has no `context_strategy` key still reads as `jit`, so existing workspaces are unchanged.
- c0f5f84: Workspace PR rules (`pr-rules.md`, the ICM router and the `workspace-pr` / `sb-pr` skills) now turn on the desktop app's Auto-fix for each PR right after `sandbox pr open`, instead of offering it. Auto-merge stays off.

### Patch Changes

- 864907c: docs(users-guide): list all four GraphQL service types (`graphql-subgraph`, `graphql`, `subgraph`, `federation`) that turn on supergraph generation, matching the code and the architecture doc.

## 0.7.0

### Minor Changes

- 821c80a: Every workspace's `.claude/settings.json` now gets `permissions.allow` rules for its services' registry test commands (the `docker exec` line `sandbox-context.md` prints, plus the bare command) and read-only git (`git diff`, `git status`, `git ls-files`), for both context strategies, on init and every `sandbox up`. Sandbox records the rules it added in `.sandbox/claude-permissions.json` and only ever removes those; hand-added rules are kept. `sandbox setup` gains an optional step that grants Claude Code read access to the standards dir in the user-level `~/.claude/settings.json` (`permissions.additionalDirectories`), so no machine path lands in a workspace; it asks first, and `--yes` never grants. (#144)

### Patch Changes

- ace07f6: `sandbox pr gate` accepts `skip_tests: { <service>: <reason> }` for a service that has a test command but no running container for its repo, so a workspace that runs no containers for the PR's repo can pass the test check. `sandbox pr status` no longer marks a `ship: tag` repo's PR `shipped` on merge because `skip_release` is set; it waits for a release tag containing the merge commit. (#145)
- 80b996f: `sandbox up` no longer accepts `-s/--services` or `--force`. It never read them: `sandbox up -s <service>` exited 0 with nothing started and no warning. Both are now rejected as unknown options. To run a service locally, add it to `.sandbox/workspace.yml`, run `sandbox init-workspace`, then `sandbox up` (#153).

## 0.6.0

### Minor Changes

- f723a0a: Validation guidance for services without a URL. `services.yaml` gains a `validate:` field (a service's own value beats its archetype's; defaults ship for `node-tool` and `mcp-client`), and `sandbox-context.md` opens with a How to validate table per service, rendering routing, Caddy and cookie sections only when a URL-addressed service needs them. `sandbox test` looks for a Playwright config in the workspace root, then each repo worktree; with no suite it runs nothing and prints each service's test command and validation instead. Fragments accept `type: extension`.

### Patch Changes

- `sandbox setup` now prunes `/etc/hosts` entries and certificate SANs for services no longer in the registry, and `sandbox setup --check` reports them as stale (before, it only caught missing hostnames). Ingress hosts entries now live in a managed `# BEGIN sandbox ingress` … `# END sandbox ingress` block. The first run moves existing `127.0.0.1` lines under the ingress domains into it, and leaves every other line alone. Fixes #105.

## 0.5.1

## 0.5.0

### Minor Changes

- 3f11a3c: One workspace-create pipeline: every entry point (`sandbox workspace`, `--browser-form`, the MCP `workspace` / `create-workspace` tools, the /workspaces pane) goes through `createWorkspace`, which fetches the issue (failing the create when it can't be read), stores it in `.sandbox/issue.md`, and renders the same `## Issue` section in ICM and JIT. New `sandbox init-workspace --refresh-issue` and `sandbox workspace --no-distill`; `sandbox connect` checks issue-tracker sign-in; a placeholder Jira `base_url` counts as unset.
- 3a8a66d: Workspace PR lifecycle (docs/workspace-lifecycle.md): per-repo PR files with an approve flip, `sandbox pr gate|open|status` (pre-PR gate runs the registry test commands, exercise evidence and the repo's release check), a PR-guard hook that blocks `gh pr create` and `/create-pr` inside a workspace, `sandbox close-out`, `remove-workspace --abandon`, a registry `repo:` block for ship detection, and lifecycle state on the workspaces pane. ICM's `ship` stage is now `propose`, and `verify.md` is now `exercise.md`.

### Patch Changes

- 0986e76: `sandbox registry sync` no longer aborts with "defined by both" when a linked git worktree of a repo sits under `paths.repos_root`; worktrees are skipped and only main checkouts are read (jbbz-sandbox/sandbox#136).
- 3abaaee: sandbox-feature-test: `setup_feature.py` resolves the workspace through `paths.workspaces_root` like `resolveWorkspace` does, so running it from a workspace root (itself a git repo) no longer scaffolds `playwright.config.ts` and the spec into the workspaces root (#107).
- 9d48be0: The create form's rules live in sandbox-core (`validateFormData`, `repoSelectionError`, `mergeFormData`), shared by the browser form and the /workspaces pane. The pane now refuses Create without a service or repo instead of failing later in provisioning.

## 0.4.0

### Minor Changes

- `sandbox setup` asks for the issue tracker (`overrides.issue_tracker`: `jira` or `github`). With `github`, issues are per repo and the tracker spans every repo in the services registry under `github_org`: `sandbox workspace` asks for a GitHub issue (`repo#n`, `owner/repo#n` or an issue URL; `--github-issue`) instead of a Jira ID, `CLAUDE.md` links it, and the issues guide sends app-code issues to those repos' issues. With `jira`, the issues guide sends them to the workspace ticket's Jira project. Jira links now use `jira.base_url` instead of a hardcoded site.
- The `sandbox workspace` terminal wizard now renders from the same RJSF form schema as the browser form and MCP UI, so every surface shows the same fields, choices and validation. Local-service choices are listed under the repo that owns them in both the wizard and the create form. Removed `--print-prompts` and `--print-form-schema` from `workspace` and `init-workspace`; the form schema is built in-process by `getFormSchema`.

### Patch Changes

- `sandbox setup` run from a checkout now says why it can't install the VS Code extension (no bundled `.vsix`) and points at building it from `packages/vscode-plugin`. The README documents installing the CLI from a clone with `npm link -w apps/cli`.

## 0.3.0

### Minor Changes

- Everything `sandbox connect` generates now lives under `~/.sandbox/infra/` instead of inside the CLI package: the Caddyfile, `features.json`, the pinned kubeconfig, the k8s forwards table, and (new) a `compose/k8s-forwards.override.yml` carrying the `k8s-forwards` ports and aliases that used to be rewritten in place inside `shared-infra.yml`. A global `npm install -g` therefore works on a root-owned prefix, and an upgrade no longer deletes a file a running container is mounting. **After upgrading, run `sandbox connect` once**: `docker compose` recreates `sandbox-caddy` and `k8s-forwards` on the new mount paths. The `sandbox-tools` skills read the Caddyfile from the new location.
- The headless MCP server (`apps/mcp`) is bundled into the CLI package as `dist/mcp.js`, so `sandbox mcp` and the MCP server `sandbox connect` starts on 3002 work from an `npm install -g` with no checkout. `sandbox dashboard` falls back to that bundle when the workspaces dashboard app is absent, which keeps the `sandbox-tools` plugin's MCP entry serving the `sandbox-*` verbs on a package install; the dashboard itself (Jira, PRs, MCP-App UI) stays checkout-only. `sandbox connect` no longer prints a dashboard URL it did not start. Sourcemaps are dropped from the tarball. The sandbox-diagnose and sandbox-caddy-reload skills no longer import `dist/lib/caddy.js`, which the bundle never emitted.
- `sandbox detect` now generates a repo's `.sandbox/services.yaml` from its package manifests, Dockerfiles, docker-compose files, Helm charts, k8s manifests and kustomize overlays, and re-runs only add what is missing. `--assist` asks Claude about the fields the scan had to guess. The old changed-service report is gone; the `sandbox-detect` MCP tool now returns the proposed fragment and writes it with `write: true`.
- The Sandbox Workspaces VS Code extension ships in the CLI package as `dist/sandbox-workspaces.vsix`, and `sandbox setup` offers to install it (section 8, now "VS Code"). It is versioned with the CLI, so a re-run upgrades a stale install and `--check` reports one. Only the packaged `.vsix` is ever installed — a checkout has none, since `prepack` builds it, not `build`.

## 0.2.0

### Minor Changes

- `~/.sandbox/services.yaml` is now generated from each repo's `.sandbox/services.yaml` fragment. `sandbox setup` scans `paths.repos_root` after cloning, merges the fragments under the sandbox's archetype/MCP defaults and over a new per-machine `~/.sandbox/services.local.yaml` (which now holds `k8s_context` and any hand edits), and writes the registry. New `sandbox registry sync` / `sandbox registry --check` run that step alone. A pre-existing hand-written registry is backed up to `services.yaml.bak-<ts>` on the first run; move its entries into the owning repos' fragments. The demo and empty registry seeds are gone: with no fragments found, setup says so instead of writing a skeleton.

### Patch Changes

- claudeck is gone from this repo for good: `sandbox connect` no longer tries to start it (it lives in its own repo and starts itself), the `claudeck` self-host service is dropped from the sandbox registry fragment, and the `claudeck:sync` script moved with the folders merge into claudeck's workspace plugin.

## 0.1.3

### Patch Changes

- `.sandbox/workspace.yml` gains a `context_strategy` field (`jit` or `icm`, defaulting to `jit`) that selects which context layer `init-workspace` generates and `up` refreshes. `sandbox workspace` and `sandbox init-workspace` gain a matching `--context-strategy` flag (env: `SANDBOX_CONTEXT_STRATEGY`).
- `sandbox code [feature]` opens a workspace in VS Code, using the same `openWorkspace` call as the dashboard's `open-workspace` tool. With no argument it reads `FEATURE` from a `.env` file.
- `sandbox skills`, `sandbox notes context` and `sandbox hooks gate` now dispatch through the workspace's `context_strategy` instead of assuming jit. `skills check`'s success line reads `Context layer fresh (<id>).`, and the "lags" hint now fires whenever the strategy's `check()` reports anything (previously only on drift). The MCP `sandbox-skills` tool returns `{ drift: string[] }` for `check` and `{ wrote: string[] }` for `sync`; `sandbox-hooks` now refreshes the workspace's context layer (jit: re-merge hooks; icm: remove sandbox-managed hooks) and returns `{ strategy: string }` instead of a hook file path. `sandbox-workspace`/`sandbox-init-workspace` gain a matching `context_strategy` argument.

## 0.1.2

### Patch Changes

- Phase gate: in a `feature` workspace, the PreToolUse gate denies source edits until a `decision` note in `.sandbox/notes/` reads `status: decided`; in a `bugfix`/`incident` workspace, until a `finding` note exists. `init-workspace` compiles the gate into `.sandbox/standards.json` as `phase_gate`; `sandbox skills sync` keeps it up to date but never adds it to a workspace that doesn't have it yet. Edits under `.sandbox/` are never gated, and the gate fails open on anything it can't read.
- The workspace's `work_type` now selects its JIT phases. The generated `CLAUDE.md` shows a **Work type** line, a **Gate** line and only that type's By-phase rows (a `refactor` has no research row, a `spike` only research, `bugfix`/`incident` skip review), and the seeded handoff starts at the type's first phase. `sb-research` ends a `feature` in a `decision` note with `status: decided` that records the user's answers and the approved design, and ends a `bugfix`/`incident` in a `finding` naming the root cause. An empty or unknown work type renders as before.

## 0.1.1

### Patch Changes

- Route the last ten direct `console.*` writes in `sandbox-core` (`compose`, `browser`, `safari`) through the reporter, so a library import can no longer corrupt `sandbox mcp --stdio`'s JSON-RPC stream. CLI output is unchanged, byte for byte.
- The dashboard's workspace up/stop/restart/down now call `sandbox-core/lifecycle` in-process instead of spawning the CLI, using a new `collectingReporter()` to build the transcript they return. Adds guards for a workspace with no `FEATURE` and for `FEATURE=infra`, and reloads the proxy after `down` (which `lifecycle.down()` does not do).
- The k8s port-forward container now retries the cluster check at startup and exits non-zero if it never succeeds, instead of sleeping forever. Sleeping disarmed the `restart: unless-stopped` policy, so losing the boot race against the cluster left every forward dead until someone restarted the container by hand.
- `sandbox up` can now actually repair an unhealthy k8s-forwards container. It ran `docker compose up -d`, which is a no-op for an already-running container — so the repair reported success without doing anything, and `up` then waited out its timeout for tunnels that were never coming back.
- `sb-research` gains the delegation rule (delegate for a conclusion, read inline what a correctness claim rests on), and `sb-implement`'s test-log example no longer teaches a loose `grep -i 'fail|error'` — that pattern returns 158 matches on a passing run of this monorepo's own suite.
- Ship `infra/compose/scripts/sandbox-install-startup.sh` (docker/compose/kubectl into a feature tools volume) and let the dashboard bind `HOST`, so the sandbox repo's own apps and packages can run as sandbox services.
- Workspaces carry only the context their sessions use. `init-workspace` seeds the `starting_prompt` handoff even after an older placeholder (which it marks superseded), and projects only the workspace's active `sb-*-standard` skills. The generated `CLAUDE.md` drops the Feature Testing section and the service map, and `sandbox-context.md` is scoped to the workspace's own hosts with the feature URL. The tester agent runs a proxy smoke check, the researcher agent carries the investigation method, and `sb-research` is a thin dispatcher.
