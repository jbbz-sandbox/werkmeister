# Workspace lifecycle: from first commit to close-out

Every workspace follows one process, whichever context strategy (`icm` or `jit`) it uses and whichever skill or command was asked to "make a PR".

Step by step, on each surface: [Create a workspace](tasks/create-workspace.md), [Run a workspace](tasks/run-workspace.md), [Close out](tasks/close-out.md).

## Words

Each term means one thing here.

| Term | Meaning |
|---|---|
| **icm** | the context strategy built from numbered stages, each a contract plus an `output/`: [ICM workflows and stages](icm-workflows.md) |
| **jit** | the other context strategy: phases are notes in `.werkmeister/notes/`. JIT is experimental; ICM is the supported strategy. |
| **Test** | run each touched service's registry `test:` command; the exit code decides |
| **Exercise** | observe the change in the workspace's running containers; PASS/FAIL per check |
| **Gate** | every pre-Open check below passes |
| **Approve** | the person sets a PR file to `status: approved` |
| **Open** | `werkmeister pr open` creates the PR in the code repo |
| **Merge** | the person merges the PR |
| **Ship** | the merge is part of a release — the work is done here |
| **Verify** | checking the change in production. Defined, not built. |
| **Close out** | `werkmeister workspace close`: record, close the issue, remove the workspace, delete merged branches |

## States

```
working → ready → pr-open → merged → shipped → closed-out
                     ↘──────── abandoned ────────↗
```

The state is read from the PR files alone (`lifecycleOf` in `packages/werkmeister-core/src/pr_state.ts`), so the workspaces pane shows it without a network call.

| State | When |
|---|---|
| working | no PR file yet, or some still `draft` |
| ready | every PR file `approved` |
| pr-open | at least one PR file `open` |
| merged | every PR file `merged` or later |
| shipped | every PR file `shipped`, `closed` or `abandoned` |
| abandoned | every PR file `abandoned` |
| closed-out | `closeout.md` exists at the workspace root |

## Rules

1. **The workspace root branch is a record only.** Commit it; `werkmeister pr open` and `werkmeister workspace close` push it. Never open a PR from it, never merge it.
2. **PRs come only from code worktrees**, one per repo touched, each from its PR file.
3. **The gate** (below) passes before a PR opens.
4. **Only `werkmeister pr open` opens PRs.** A PreToolUse hook enforces this.
5. **Auto-fix is always on.** `werkmeister pr watch` wakes the session that opened the PR when a check fails, a review comes in or the PR conflicts with its base, with the cause in the message. A repo whose `main` ruleset requires conversation resolution refuses to queue a PR with an unresolved review thread, outdated ones included. Once you address a thread, resolve it with `werkmeister pr thread [repo] <thread> --fixed <sha>`, `--declined "<why>"` or `--outdated "<what changed>"` (the wake lists each thread's id). Or leave it open for the person with `--ask "<question>"`, which `/check-in` shows. Before you change code for a review comment on an open PR, run `werkmeister pr hold [repo] "<what you are fixing>"`. It makes the PR a draft that says why and takes it out of the merge queue. `werkmeister pr push` marks it ready again; after a plain `git push`, or when nothing changed, `werkmeister pr hold --done` does. On a conflict, rebase onto `origin/<base>`; never merge the base into the branch, or GitHub can't rebase-merge it. A conflict in a generated file (a snapshot, a lockfile): take the base's copy and regenerate it with the repo's generator (`.werkmeister/werkmeister-context.md` names it); never hand-merge it. Do the same after a rebase that applied cleanly: a generated file both sides changed is line-merged and can be stale, so regenerate it and amend it into its ticket's commit. `pr open` does both after its own rebase when the repo has a registry `regenerate:`. Its base row names each file `.gitattributes` marks `linguist-generated` that it could not regenerate. Then the session pushes it with `werkmeister pr push [repo]`, a force-push with a lease on `origin/<branch>` that refuses anything but the workspace's own clean branch with no merge from its base. Before the push it runs only the tests the fix reaches. After it, the session waits for the automated review of that commit, reads its summary comment and the unresolved threads, then reruns the gate's tests once. A green check whose summary says the review stopped before it finished is not a review: the session reruns it. `pr watch` sends no wake for a clean review, so the session waits in its turn with `gh pr checks <url> --watch`, for up to 20 minutes. When the PR gets no automated review (the repo has none, or it skips drafts or docs-only PRs), it reruns them right after the push. When the review isn't in after 20 minutes, it reruns them anyway. Don't turn on Auto-fix in the Claude desktop app (`ccd_pr`). Never turn on auto-merge.
6. **Merge is the person's act.** Tooling never merges. On a repo with a merge queue, the queue's method decides how every PR merges (`gh api repos/<repo>/rules/branches/<base>`, the `merge_queue` rule's `merge_method`); without one, squash is the default. A PR that needs another method says so at the top of its body, and the person merges it that way, bypassing the queue. A grouped PR (`group` in `workspace.yml`) says "Rebase and merge, not squash" and keeps its per-ticket commits (`werkmeister pr gate` warns when the base won't allow it). A PR whose commit SHAs must survive (e.g. a commit listed in `.git-blame-ignore-revs`) says "Merge with a merge commit", since squash and rebase both rewrite SHAs. A PR the repo's own automation queues (a release bot's version PR) is the exception: leave it to that automation, and don't tell the person it's theirs to merge.
7. **Close out only once every PR file is `shipped`, `closed` or `abandoned`.**

Each workspace gets these as `_shared/pr-rules.md` (ICM) or `.werkmeister/pr-rules.md` (JIT), routed from its `AGENTS.md`.

## PR files

One per code repo touched at a time, named `pr-<worktree>[-<slug>].md`, where `<worktree>` is the code worktree's directory name. The first PR for a worktree is `pr-<worktree>.md`; a follow-up adds a slug ([Follow-up PR](#follow-up-pr)).

- ICM: `stages/NN_propose/output/`. Workspaces generated before the rename use `NN_ship/`. A template with neither (spike) uses its last stage's `output/` ([Spikes](#spikes)).
- JIT: `.werkmeister/notes/`. Not a note: notes are named `NNN-*`.

```markdown
---
worktree: werkmeister           # the code worktree; optional for pr-<worktree>.md, written by werkmeister pr new
repo: jbbz-sandbox/werkmeister     # the code repo on GitHub; never the workspace repo
branch: jayboyer/werkmeister-133-workspace-pr-lifecycle
base: main
status: draft                  # draft | approved | open | merged | shipped | closed | abandoned
url:                           # written by werkmeister pr open
merge_sha:                     # written by werkmeister pr status
release:                       # the release tag that shipped it, written by werkmeister pr status; `none` when the gate's release check found nothing to bump, written by werkmeister pr open, written by werkmeister pr status for a merged `skip_release` PR with no changeset (changesets repos), or set by hand for a change that ships nothing
reason:                        # required for closed / abandoned
skip_tests: {}                 # <service>: <reason> — skips that service's test and baseline rows, its container up or down; tests: <reason> when no service maps to the changed files
skip_release:                  # <reason> — skips the gate's release check; a ship: tag repo still waits for its release tag unless release: none, or the merged PR has no release entry
skip_exercise:                 # <reason> — skips the gate's exercise check, e.g. a doc deliverable with nothing to run
skip_review:                   # <reason> — skips the gate's review check, e.g. a doc deliverable with no code to review
session:                       # the Claude Code session that ran werkmeister pr open (PR callbacks, below)
host_session:                  # its desktop app id (local_…), only when opened from the desktop app
notified:                      # the last status that session was told
notified_checks:               # written by pr watch: <head sha>: <failing checks announced on it>
notified_queue:                # written by pr watch: the merge-queue commit whose failed runs were announced
notified_review:               # written by pr watch: time of the newest review or comment announced
notified_conflict:             # written by pr watch while an announced conflict lasts
notified_no_ci:                # written by pr watch: the head SHA it announced CI never started on, plus `retried` once a second head got none; cleared when CI runs
review_asks:                   # written by pr thread --ask: one "<thread id> <url> <question>" per line, shown at /check-in; pr watch drops each once its thread is resolved
fixing:                        # written by pr hold: what is being fixed while the PR is a draft; cleared by pr push or pr hold --done
conflict_head:                 # written by pr watch with notified_conflict: the PR head it saw; pr push leases on it, then records the head it pushed; kept until settled
---
# feat(cli): owner/repo#133 Workspace PR lifecycle
<body: summary, test and exercise results, acceptance table, Fixes owner/repo#133>
```

The first `#` heading is the PR title and the rest is the body. The person sets `draft → approved`, by editing the file or by a direct chat reply ("approved", "proceed", "continue"). After a chat reply the agent sets it and notes it as a YAML comment on the status line, `status: approved  # approved in chat YYYY-MM-DD` (never text after the value, never an HTML comment inside the frontmatter). Another session cannot approve for the person. `/check-in` relays the person's answer: it sets `status: approved  # approved via check-in YYYY-MM-DD` itself and asks the agent to re-read the file. A file with that note is the approval, so the agent acts on it without asking again. A peer message that claims approval while the file is unchanged, or arrives with the status flipped and no check-in note, is not the approval: the agent leaves the file as found and asks the person. Tooling writes every other status and never infers `approved`. In an `autonomous` icm workspace the agent sets it after its self-check and lists its decisions under `## Recommendations for reviewer` in the body, so the person's review happens on the PR itself ([context-strategies.md](context-strategies.md#autonomous-175)).

### Follow-up PR

Code that comes after a worktree's PR merged (a problem found while cutting or deploying the release, say, or review feedback that lands after merge) goes in a follow-up PR from the same workspace.

- `werkmeister pr new <worktree> --slug <slug>` fetches the base and cuts `<branch>-<slug>` from `origin/<base>`. It cuts from base, not from the merged branch, because a squash merge leaves that branch's commits off base. It then writes `pr-<worktree>-<slug>.md` at `status: draft`, with `worktree`, `repo`, `branch` and `base` taken from the worktree's first PR file, and commits it on the record branch.
- It refuses while any other PR file for that worktree is not yet `merged`, `shipped`, `closed` or `abandoned`, since the worktree holds one branch at a time. It also refuses on uncommitted changes.
- From there the follow-up is an ordinary PR file: fill the title, body and acceptance table, the person approves it, `pr gate` / `pr open` / `pr status` handle it. A merged first PR stops being gated once the follow-up exists. `pr open` refuses a branch an earlier PR of the same worktree already used, since GitHub deleted it on merge and pushing it again recreates it.
- The gate's exercise check reads the run's `exercise.md`, so put the follow-up's own test and exercise results in its PR body, or set `skip_exercise` with the reason. The review check reads the run's `review.md` too, which reviewed the first PR's diff: rerun the build stage's review step over the follow-up's diff and overwrite `review.md`, and set `skip_review` only when the follow-up has no code.
- The lifecycle composes over every file: the workspace reads `working` while the follow-up is a draft, `pr-open` while it is open, and `shipped` once every file is settled. Close-out waits for all of them.
- If the issue is already Done, `pr open` comments `Follow-up PR opened: <url>` and leaves it Done ([Issue status](#issue-status)).
- After close-out the workspace is gone; a later fix needs a new workspace.

## The gate

`werkmeister pr gate [repo]` runs the checks and changes nothing. `werkmeister pr open` runs them again before opening. The PR-file checks (stages, acceptance, approved) and the exercise.md check run first. If one fails, the gate stops there and reports `tests: not run`, so a malformed PR file never waits on the test commands.

Below, `<worktree path>` is `code/<worktree>`; in workspaces created before the `code/` folder, `<worktree>`.

| Check | Passes when |
|---|---|
| stages | ICM: every stage before the one holding PR files has output. JIT: no open decision notes. |
| follow-ups | ICM only: no `status: decided` question in a stage's `decisions.md` says a follow-up is filed or deferred without naming its issue (`SW-123`, `#123` or an issues URL); the check lists each such heading. It skips a question's `Options:` list (or `Other options:`, up to three words before `options:`) but the option its answer names (`option B`), so a follow-up offered only in an unchosen option doesn't count. |
| acceptance | the PR body has a `PASS` table cell and no `FAIL` cell. The result cell holds exactly `PASS` or `FAIL`, with evidence in its own column: `\| criterion \| PASS \| evidence \|`. `\| criterion \| PASS: repro.md §1 \|` has no `PASS` cell. A `MANUAL` result (a criterion only the reviewer can check) passes, and the check lists each such row; exercise and review tables take only `PASS` or `FAIL`. |
| base | after `git fetch origin <base>`, the branch is not behind `origin/<base>`. When it is, the row names how many commits and the `git -C <worktree path> rebase --no-update-refs origin/<base>` to run (with the steps that finish it when it would conflict), and no lint or test row runs. On a branch not yet pushed, `pr gate` first asks `git merge-tree --write-tree` whether that rebase would apply with no conflict, moving nothing: when it would, and `pr open` can regenerate each `linguist-generated` file changed on both sides, the row passes with a note that `pr open` rebases it and reruns the tests, and the tests run on HEAD as is. `pr open` (not `pr gate`) first tries `git rebase origin/<base>` on a branch not yet pushed: when it applies with no conflict the row passes, says how many commits it rebased onto, and the tests run on the rebased branch. When both sides changed a `linguist-generated` file, it first starts the service whose registry entry has the repo's `regenerate:` and runs that command: no diff passes the row, and a diff is amended into the commit that last touched the file. A lockfile, a repo with no `regenerate:` or a command that fails still fails the row, naming the file. If the service can't start, the rebase is undone, so a rerun does both again. The rebase runs in a copy, so an edit made in the worktree meanwhile is kept: the row then fails and the branch doesn't move. On a conflict it leaves the branch as it was, and fails naming the conflicted files. Rebase before the first push, so no force-push is needed. A branch already pushed (it has `origin/<branch>`) passes with a note instead: `pr watch` flags the conflict, and after a rebase `werkmeister pr push` force-pushes it with a lease (rule 5). A fixture whose origin is not local skips the fetch. `pr gate --tests` has no such row: on a branch not yet pushed it fetches the base and, when the branch is behind, prints one warning before the tests with the number of commits and the rebase to run. |
| merges | the branch holds no merge commit since `origin/<base>` (`git rev-list --merges origin/<base>..HEAD`). A rebase merge queue replays only non-merge commits, so a conflict a merge resolved comes back on replay. The row names the rebase to run instead (rule 5). |
| push | `git push --dry-run --no-verify origin -- <branch>` in the code worktree exits 0; it writes nothing and runs no hook. A failure shows git's message and what to fix. When the branch changes a file under `.github/workflows/`, already pushed or not, and origin is GitHub over HTTPS, the gh login git pushes with must also have the `workflow` scope: without it GitHub refuses the push, so the row fails with `gh auth refresh -h github.com -s workflow`. Scopes the gate can't read (a fine-grained token, another credential helper) pass with a note. `pr gate --tests` runs it too on a worktree with changes, for the PR file's `branch:` or else the checked-out branch: there a failed push still runs lint and the tests and keeps their recorded pass, and a branch rewritten since its last push passes, unless it needs that scope and the login lacks it. |
| fixups | no `fixup!`, `squash!` or `amend!` commit in `origin/<base>..HEAD`. Checked before lint and the tests, with `pr gate --tests` too; when it fails no test row runs, and it names `werkmeister pr autosquash` (`pr rebase --autosquash <repo>` when that refuses on a generated file). A failed revert row names it too |
| clean | `git status --porcelain` in the code worktree is empty |
| lint | when the repo's registry `repo:` sets `lint`, that command exits 0, for any diff. It runs from the repo root in one of the repo's containers, like the release check. A failure shows its output as described below the table. No `lint` key means no row. |
| test `<svc>` | the registry command for each touched service exits 0. It runs with `docker exec` in the service's container, or in any running container of its repo, because they all mount the worktree at `/app` with its `node_modules`. It is killed, and the row fails saying so, after the service's registry `test_timeout:` seconds (default 1800). When the repo has none running, the gate starts one (`docker compose up -d --wait <svc>`, preferring a cli/library/extension service, which only sleeps) and stops it when the gate ends, pass or fail. When the branch's own fragment renders a touched service differently from `compose.yml` (a new `environment:` entry, `node_modules_volume`, image, …), the gate starts that service from a gate-only `compose.gate.yml` rendered from the branch, runs its checks there, then recreates it from `compose.yml` (or stops it, if it wasn't running) and deletes the file. A service with no command, or one whose container could not be started, fails. The exception is a start that fails for a missing secret when the workspace doesn't run the service and no changed file maps to it, as when a root `turbo.json` reaches every service: its row passes, reading `skipped: no changed file and no secret here (…)`, and CI still tests it. A service `skip_tests` names with a reason is skipped, its container up or down, and its baseline row with it. A row another row in the same gate already covers is not run and its container is not started: covered means the service sets `test_covered_by: <service>`, or its command is the other row's but with a strict subset of its `--filter`s. That row reads `covered by <service>` and passes or fails with the covering row (`covered by <service>, which failed`). A local `api`/`web` service is never covered, since its baseline needs its own container. Nor is a service whose branch settings change, declared cover or not: it starts from `compose.gate.yml` and runs its own row there, so those settings are tested. |
| tests | when the diff is non-empty, touches no service, and has files outside `no_service_paths` (the registry has no `repos:` entry, or no `services` for the worktree), the gate fails a `tests` row naming those files, unless `skip_tests: { tests: <reason> }` is set. A worktree of the repo that holds the standards tree (`overrides.standards_dir`) needs no reason when every such file is in that tree: its row passes, `docs only: <worktree> is a worktree of the standards tree, no tests to run`. An empty or docs-only diff gets no row. When the diff touches some but not all of the repo's services, a passing `tests` row names the rest: `not touched, not run: <svc>, …`. When a file under no mapping makes every service run, the passing row names it instead: `every service: no path_mappings or no_service_paths entry for <file>, …`, so the folder gets mapped rather than started again. A change to the repo's own `.werkmeister/services.yaml` gets its own passing row: `fragment: .werkmeister/services.yaml changes <svc>, …` (or `changes no service entry`), or `every service: .werkmeister/services.yaml changes repo: <key>, …` (see Touched services below). So does `pnpm-lock.yaml`: `lockfile: pnpm-lock.yaml changes importers <path>, … → <svc>, …`, or `every service: pnpm-lock.yaml changes <reason>`. |
| coverage | never fails. Only when the registry `repo:` sets `coverage_check`, no test row failed and a test row wrote a coverage report; `pr gate --tests` has it too. It compares each package's lines % with main's, as CI does ([coverage.md](coverage.md) § In CI), and the row starts with `warning:` and names each package that fell by more than `max_drop` points, and by how much. A rerun after `retry later` also compares the reports of the rows it kept. With no baseline to compare with it says so. |
| exercise | `exercise.md` (ICM: any stage output; JIT: `.werkmeister/notes/`) has a `PASS` cell and no `FAIL`, unless `skip_exercise` gives a reason. In a table with a `result` column, every result cell is exactly `PASS`: `FAIL — reason` is a FAIL row, and any other text fails too. Only table lines outside code fences count, with inline code left out, so a cell quoted in a bullet or a fence is no result. The acceptance and review checks apply the same rules. |
| review | `review.md` (any ICM stage output) has a `PASS` cell and no `FAIL`, unless `skip_review` gives a reason. Checked only when a stage's `CONTEXT.md` names `review.md`; rerun `werkmeister workspace init` to opt an older workspace in. |
| baseline `<svc>` | for a touched local `api`/`web` service `skip_tests` doesn't name: its own container is running and its `health_endpoint` probe passes, the one `feature status` runs on a forward: an HTTP path answers below 500, `redis`/`postgres`/`mysql` answer their handshake, `""` accepts a TCP connect |
| release | for a `ship: tag` repo with a `release_check`, that command exits 0, unless `skip_release` gives a reason. It runs before lint and any test command, so a missing changeset fails in seconds and the gate reports `tests: not run`. It runs in a running container of the repo, after one `up` re-runs its setup one-shot, or else in the first container the tests would start (one that starts from `compose.gate.yml` excepted). When the only running containers are paused or recreated from `compose.gate.yml`, or that start fails, it runs after the tests as before. `skip_release` affects only this check; `werkmeister pr status` still waits for the release tag. When the check runs and reports nothing to bump (changesets' `NO packages to be bumped`), `werkmeister pr open` writes `release: none`. When a PR that sets `skip_release` merges with no `.changeset/*.md` in its diff, in a repo whose `release_check` is changesets', `werkmeister pr status` writes `release: none` and marks it shipped on that run. Otherwise, a change that ships nothing must set `release: none` itself, or it stays `merged` and `werkmeister workspace close` refuses. Examples: another release tool, a PR already recorded `merged`, or a PR with 100 or more files (gh lists at most 100). |
| approved | `status: approved` |

The follow-ups check also skips a paragraph starting `Alternative:` or `Other option:` (or their plurals), unless the answer says it chose the alternative or the other option. The research contract tells agents to write `Alternative:`.

A failed lint, test or release row shows the lines naming failing tests (`not ok`, `✖`, `×`, `FAIL`) from anywhere in its output, then its last 15 lines (5 for release), then `full log: <path>`. Each of these rows writes its whole output to `.werkmeister/logs/gate-<repo dir>-<row>.log` in the workspace root (e.g. `gate-werkmeister-test-cli.log`), overwritten on every run and committed on the record branch by `pr open` with the other logs in that folder (`pr-open.log`, `gate-run.log`), so finding a failing test never means re-running the gate by hand. `.werkmeister/` itself holds state and config; a workspace initialised before the logs folder existed keeps its loose logs there, and `pr open` still commits them.

**Touched services** come from `git diff --name-only origin/<base>...HEAD`. Each file maps to a service through the registry's `repos.<repo>.path_mappings`, by longest prefix; a mapping may name a list of services, e.g. a shared package's importers. A file under one of the repo's `no_service_paths` (registry `repo:`, below) touches no service, so a docs-only diff runs no service tests; the release check still runs. Any other file under no mapping marks every service in the repo as touched.

The repo's own `.werkmeister/services.yaml` (when no mapping covers it) is the exception. The gate renders the branch's fragment, as it does for the test commands, and compares it with the fragment at the diff's base (`git merge-base origin/<base> HEAD`), rendered the same way. It doesn't compare with the machine registry, which `werkmeister registry --from` may have synced from this branch. Only the repo's services whose rendered entries, or the archetypes they name, differ are touched, so a changed `test:` runs that one service. Every service is touched by a change to a `repo:` key (`lint`, `release_check`, …), or to one of the repo's own `setup_services` entries, since its install serves every container. A `path_mappings` or `no_service_paths` change touches every service only when it maps a file of this diff differently. A change to comments or anchors that renders the same touches nothing. With no fragment on the branch or its base, the file stays unmapped and every service runs.

`pnpm-lock.yaml` (when no mapping covers it) is mapped by its content too. The gate compares the worktree's lockfile with the one at the diff's base and touches the services at the `importers:` entries that differ, each mapped like a file under that importer. So a dependency added to one package runs that package's service. Every service is touched by a change to the root importer `.`, to an importer no mapping covers, or to a top-level key (`lockfileVersion`, `settings`, `overrides`, …). So it is by a change to a `packages:` or `snapshots:` entry present on both sides, since an unchanged importer may resolve to it. New entries alone touch nothing beyond the importers that changed. The passing `tests` row names it: `lockfile: pnpm-lock.yaml changes importers <path> → <svc>`, or `every service: pnpm-lock.yaml changes <reason>`, where the reason is the changed shared entry or key, or `importer <path>, which no path_mappings or no_service_paths entry covers`. With no lockfile on the base, or one that doesn't parse, the file stays unmapped and every service runs.

The test commands also appear in `.werkmeister/werkmeister-context.md` under "Test commands", each followed by the repo's `lint:` when it has one, so a run there also covers the gate's lint row.

## Ship detection (registry `repo:`)

A repo's registry fragment (`<repo>/.werkmeister/services.yaml`) says when its merges count as shipped:

```yaml
repo:
  ship: tag                                   # merge (default) | tag
  release_tag: "werkmeister@*"  # glob for git tag --list; required for ship: tag
  release_check: pnpm changeset status --since=origin/main
  coverage_check: { workflow: ci.yml, max_drop: 1 }  # the gate's coverage row: warn when a package's lines % fell more points than this
  lint: pnpm exec biome ci .                  # the gate's lint row; any ship mode
  format: pnpm exec biome check --write {files}  # run by the agent on the files it touched, before tests
  no_service_paths: [docs, .changeset, .gitignore, README.md]  # prefixes that touch no service in the gate
  path_mappings: { plugins: werkmeister-core, packages/ui: [web, admin] }  # paths no service's `path:` owns → the service(s) that test them
  components: { gate: "pr gate, test rows", harness: { description: "harness adapters", paths: [packages/core/src/harness] } }  # the project's tracker components (name → what it covers); triage groups tickets by them, `issue create` sets one on a new ticket, and `paths` prefixes map a ticket's named files to one
  sync_on_merge: warn                         # warn (default) | auto: when a merged PR changes this fragment
```

`werkmeister registry sync` merges this into `repos.<repo>` of `~/.werkmeister/services.yaml`.

- With `ship: merge`, a merged PR is shipped as soon as it merges.
- With `ship: tag`, it is shipped once a tag matching `release_tag` contains its merge commit (`git tag --contains`). A PR file with `release: none` needs no release, so it is shipped as soon as it merges.
- `release_check` stops a PR that would never reach a release. For changesets, a branch that changes a package without a changeset fails it.
- `coverage_check` turns on the gate's `coverage` row. `workflow` is the file in `.github/workflows/` whose merge-queue runs upload a `coverage-summary` artifact, and `max_drop` is the limit in points.
- `lint` is the repo's lint/format check (the gate's `lint` row). Set it to CI's own command so a format error fails before the PR opens.
- `format` is the command that formats the files an agent touched, e.g. `uv run ruff format {files}` or `./gradlew spotlessApply`. `{files}` is replaced with those files; without it the command runs as written. `.werkmeister/werkmeister-context.md` shows it (and `release_check`, for `ship: tag`), and the implement contract runs it before the tests. The gate does not run it. With no `format`, the contract has no format step and `lint` catches formatting.
- `sync_on_merge` covers a merged PR whose diff changes this fragment. With `warn`, `pr status` prints `registry sync needed: <repo> fragment changed in <url>` and puts it on the workspace card. With `auto`, it fast-forwards the repo's source checkout (only when it is on the PR's base branch with no uncommitted changes), and runs `registry sync` (a hand-written registry is left as is). It then prints the services added, removed or changed, and names each running feature that uses a changed service with `werkmeister feature up <feature>` to apply it. It restarts nothing. When the checkout isn't ready, `auto` prints the notice and tries again on each later pass. A machine pins its own choice in `~/.werkmeister/services.local.yaml` under `repos.<repo>.sync_on_merge`, which wins over the fragment. In an autonomous workspace `auto` acts as `warn`: the agent can edit the PR file, so the pull and sync wait for you to run `werkmeister registry sync`. The PR file's `registry_sync:` records the step: `pending`, `needed` or `synced`.

## Commands

| Command | Does |
|---|---|
| `werkmeister pr gate [repo]` | run the gate, change nothing; `pr open` runs it too and opens nothing when it fails, so use this only to check without opening. Skips a merged PR file whose worktree has a follow-up in progress. `repo` is a worktree (its PR files) or one PR file's name (`werkmeister-why-page`), for every `pr` action. `--tests` runs only the lint and test rows, in the container, on the uncommitted tree, with no PR file needed: the implement stage's container run |
| `werkmeister pr open [repo]` | for each `approved` PR file: gate, push the branch, reuse or create the PR, write `status: open` and `url`, move the issue to `in_review` ([Issue status](#issue-status)), commit and push the PR file on the record branch |
| `werkmeister pr status` | for `open` files, read `gh pr view` and write `merged` + `merge_sha` or `closed`, and `review: changes_requested` while a review asks for changes. For `merged` files, write `shipped` (+ `release`) per the registry. When the merged PR changed the repo's fragment, sync or warn per `sync_on_merge` ([Ship detection](#ship-detection-registry-repo)). Moves the issue per [Issue status](#issue-status). Commits and pushes the changed PR files on the record branch. For each open PR, prints `<n> unresolved review threads: <links>` while any is unresolved ([Review threads](#review-threads)). |
| `werkmeister pr thread [repo] <thread> --fixed <sha> \| --declined "<reason>" \| --outdated "<note>" \| --ask "<question>"` | reply to one review thread on the workspace's open PR, then resolve it; `--ask` leaves it open and lists it in `review_asks:` for `/check-in` ([Review threads](#review-threads)) |
| `werkmeister pr hold [repo] "<what you are fixing>" \| --done` | while the session fixes something on the workspace's open PR: make it a draft, take it out of the merge queue (a queued PR can still merge as a draft) and comment the reason. To mark it ready again: for a new commit, `git push`, then `--done`; for a rewrite, `pr push`; with nothing to push, only `--done`. The person queues it again. Written to the PR file as `fixing:`; a `hold:`, or a draft the person made, stays |
| `werkmeister pr new <worktree> --slug <slug>` | after that worktree's PRs merged: cut `<branch>-<slug>` from `origin/<base>` and write a draft `pr-<worktree>-<slug>.md` ([Follow-up PR](#follow-up-pr)) |
| `werkmeister issue start` | the first stage or phase began: move the workspace's issue to `in_progress` if create has not already ([Issue status](#issue-status)), then fast-forward each code worktree with no commits of its own to `origin/<base>`, or print how far behind it is |
| `werkmeister pr adopt <pr-number\|url> [repo]` | for a fix that landed outside the workspace: write `pr-<repo>.md` from `gh pr view` (`repo`, `branch`, `base`, title, `url`, `merge_sha`, `status: merged`, or `open` for an open PR, and `adopted: true`), then run `pr status` on it. `repo` defaults to the workspace's only code worktree. When `pr-<repo>.md` is taken, writes `pr-<repo>-<number>.md` with `worktree: <repo>`. Refuses if a PR file already has that PR's URL, or the PR closed unmerged. |
| `werkmeister pr watch` | from anywhere: one PR callback pass (below) over every workspace, for terminal sessions: status changes, and failed checks, reviews and conflicts on open PRs, then one idle-reaper pass ([Containers after a PR](#containers-after-a-pr)). `werkmeister machine setup` offers to run it every 10 minutes (launchd on macOS, a crontab line elsewhere). `werkmeister pr watch --install` / `--uninstall` add or remove that schedule directly. Logs: `~/.werkmeister/pr-watch.log`. With [GitHub push events](github-ingest.md) set up, the daemon also runs a pass for a repo within seconds of a GitHub event on it |
| `werkmeister pr adopt --no-pr "<reason>" [repo]` | for a fix already on base with no PR: write a `closed` PR file with the reason |
| `werkmeister workspace close [name]`, `werkmeister workspace abandon "<reason>" [name]` | end the workspace (below): shipped, or not |
| `werkmeister remove-workspace <name>` | deprecated alias, kept for one release: prints "use `werkmeister workspace abandon`" and removes as before | <!-- docs-check: ignore -->

The workspaces pane shows the state on each card. It offers **↻ PRs** (`werkmeister pr status`) while a PR is open or merged, and one end button, which asks twice:

- **✓ Close out** once every PR is shipped (or closed / abandoned), or for a spike with no PR files, or with `--no-pr "<reason>"` (MCP `no_pr`) when the work changed no repo. That last case needs no PR files, `postmortem.md` present, and every code worktree clean with no commits ahead of its base. It closes as done (issue moved to done with `No PR needed: <reason>`, usage outcome `shipped`), never as abandoned;
- **✕ Abandon…** otherwise, with a reason field the second press needs filled.

The workspaces MCP server has the same actions as `workspace-pr` and `close-out` (with an optional `abandon` reason).

## PR callbacks

Once `werkmeister pr open` opens a PR, the session that opened it hears when the PR merges, ships or closes, and is woken to fix a failed check, a review or a conflict while it is open. There is nothing to set up: Desktop sessions get the message through the app, terminal sessions through `werkmeister pr watch` ([Commands](#commands)).

<details>
<summary>How it works</summary>

`werkmeister pr open` records which session opened each PR (`session`, plus `host_session` inside the desktop app), from the `CLAUDE_CODE_SESSION_ID` / `CLAUDE_CODE_HOST_SESSION_ID` Claude Code gives its commands; run by hand, it records the workspace's newest session. Every workspace gets one; there is no flag.

A pass runs `werkmeister pr status` for each workspace with a callback and tells the session once per change:

| Status | Message |
|---|---|
| merged | PR `<url>` merged. Run `werkmeister pr status`, then follow the workspace router. |
| shipped | PR `<url>` shipped in `<tag>`. Ask the person whether to run `werkmeister workspace close`. |
| closed | PR `<url>` was closed. Report it to the person. |

`notified` is written before the message goes out, so a failed delivery is logged and not repeated. Once the PR is shipped, closed or abandoned the callback fields are removed. A pass never merges and never closes out.

While the PR is open, the same pass also wakes the session when it needs work (rule 5), all new events in one message:

| Event | Message starts | Cause in the message | Claimed in |
|---|---|---|---|
| a check on the head commit fails (`FAILURE`, `TIMED_OUT`, `STARTUP_FAILURE`; a status `FAILURE`/`ERROR`) | check `<name>` failed on PR `<url>`, fix it. | the failed tests, then the first error lines, of `gh run view --job <id> --log-failed`, or of the job's own log while the rest of its run still goes | `notified_checks`: the head SHA and the names announced on it. A new head announces every failing check again |
| a merge-queue run (`merge_group`, on `gh-readonly-queue/<base>/pr-<N>-…`) of the PR's newest queue entry fails, in any of its workflows: GitHub drops it from the queue while its head checks stay green | check `merge queue (<workflow>)` failed on PR `<url>`, fix it. | the first error lines of `gh run view <run> --log-failed` | `notified_queue`: the queue entry's commit. A re-queued entry that fails wakes again |
| a CHANGES_REQUESTED review, a review or PR comment, or an inline comment | address the review on PR `<url>`: | the comments, quoted (`path:line` for inline ones; the first 5 lines of 200 characters, and for a longer one the `gh` command that prints it all), then each unresolved review thread with its id and the `werkmeister pr thread` lines ([Review threads](#review-threads)) | `notified_review`: the time of the newest one. `pr open` sets it, so an early review still counts; a PR opened before this keeps its old comments as history |
| `mergeable` is `CONFLICTING` | PR `<url>` conflicts with `<base>`, resolve it. | `git log --oneline HEAD..origin/<base>`, then the steps: rebase onto `origin/<base>` (never merge it in), regenerate a conflicting generated file, and `werkmeister pr push <repo>` | `notified_conflict`, cleared once GitHub reports it mergeable again, so a later conflict counts; `conflict_head`, the PR head the wake saw, kept until the PR settles or the next conflict wake (a conflict flagged without one wakes again). `pr push` leases on it and refuses when origin moved since, or when the local branch never held it, so neither a fetch nor a commit pushed before the conflict is dropped |
| 5 minutes after the head's push (or the PR's opening, if later) GitHub has no workflow run, check or status for it, the PR is `MERGEABLE`, and a workflow in the worktree runs on every PR to the base (no path filter) | CI never started on `<head>` | the minutes since the push, then the steps: `werkmeister pr rebase <repo>`, or `git commit --amend --no-edit` when there is nothing to rebase, then `werkmeister pr push <repo>`. Pushing the same commit again starts nothing | `notified_no_ci`: the head SHA. If the next head gets no CI either, one more wake says to ask the person, with no push commands (`<sha> retried`), and then none until a check or status appears, which clears it |

Comments carrying the Claude Code footer (`Generated with [Claude Code]`) are the session's own replies and don't wake it. Nor does a comment that starts with `<!-- werkmeister:quiet`, which a CI job puts on a report it posts, or with `<!-- graphify-review-cap-notice`, the review bot graphify-labs' notice that its free reviews are used up. A merged or closed PR gets its status message, not a wake.

- Desktop sessions: the werkmeister mod runs a pass when a desktop session starts and every 10 minutes, and sends each message through the app (a visible turn in that session). While the app is closed they wait.
- Terminal sessions (VS Code included: only the desktop app sets `host_session`): `werkmeister pr watch` resumes them headlessly (`claude -p --resume <session>`, run in the workspace folder), on the schedule `werkmeister machine setup` installs ([Commands](#commands)). A session id the workspace no longer has is reported, never swapped for another session. A session that is still open (its hooks' record, idle at the prompt included) or whose transcript changed in the last 5 minutes is in use. Its message is not sent headless (`wake held` in the log, and `needs-you` on the workspace card, `waiting for your open session: …`). For a session its hooks record as open, the message is claimed and waits in `.werkmeister/wake-nudge-<session>.json` for that session's hooks. They hand it over on the session's next prompt or tool call (never a subagent's) or block its next Stop with it, and until then the session's own activity leaves the card at `needs-you`. A session that has closed but wrote its transcript in the last 5 minutes keeps its message unclaimed, and it goes out headless on the first pass after the transcript has gone quiet. A headless turn never runs beside a live one, whose history would fork past it. Nobody is there to approve, so the headless turn gets the workspace's autonomous allow and deny rules whether or not `autonomous` is on, and the pass waits for it to end. When it was still refused calls and left the fix behind (uncommitted edits, or commits on no remote, in the PR's worktree), that shows as `auto-fix blocked: needs approval — <tool: command; …>` in the log and on the workspace card. Refused calls it got around in an allowed form are one `auto-fix: N calls refused and retried` log line.

One lock file, `~/.werkmeister/pr-callbacks.lock`, lets one pass run at a time.

</details>

### Review threads

A repo's `main` ruleset can require conversation resolution (`required_review_thread_resolution`): the merge queue then refuses a PR while any review thread is unresolved, a thread a later push made outdated included. On the werkmeister repo it does, with no bypass, since 2026-12-10. `pr watch` decides nothing about a thread. It lists each unresolved one in the review wake, and the session that addressed it settles it with `werkmeister pr thread`:

| Verdict | Reply | Then |
|---|---|---|
| `--fixed <sha>` | `Fixed in <sha>.` (refused unless `<sha>` is on the PR head, or, for an open PR, on origin's branch while GitHub still shows the old head: push the fix first) | resolved |
| `--declined "<reason>"` | `Not changing this: <reason>` (a false positive, out of scope) | resolved |
| `--outdated "<what changed>"` | `Outdated: <what changed>`, after it re-checks that GitHub marks the thread outdated and the line it pointed at is gone from that file at the PR head (refused while the line is still there: use `--fixed` or `--declined`) | resolved |
| `--ask "<question>"` | the question | left open, listed in the PR file's `review_asks:` and shown at `/check-in` as a `review-question`; the session resolves it with `--fixed` or `--declined` once the person answers |

Before the session pushes any code fix on an open PR, for a thread or a failed check, a fresh subagent reviews that fix's diff. On a harness with no subagents, the session reviews it itself and records that. A rebase with no conflict, or a fix that only rewords text, needs no review.

It acts only on a thread of the workspace's own open PR, and every reply carries the Claude Code footer, so it doesn't wake the session again. ICM workspaces pre-approve it (`pr thread:*`). `pr status`, `pr open` on a PR that was already open, and the install-check skill's `queue-pr.sh` name the unresolved threads as `<n> unresolved review threads: <links>`; `queue-pr.sh` refuses to queue until there are none. The Changesets version PR gets no review threads, so the daily `queue-version-pr.yml` is unaffected.

**Token scope.** `pr thread` replies and resolves with your own `gh` login. A classic token needs the `repo` scope (`gh auth refresh -s repo`); a fine-grained one needs Pull requests: Read and write on the repo. Without it, the resolve fails and `pr thread` prints that fix.

### Claude review

On the werkmeister repo, Claude reviews each pull request and comments on what it finds. The workflow is [`.github/workflows/claude-review.yml`](../.github/workflows/claude-review.yml). It runs when a PR is opened, reopened, pushed to or marked ready for review. A new push cancels the review in flight.

- **What it posts.** One summary comment, found by its hidden `<!-- claude-review -->` marker and edited on each push. An edit wakes no session, so rule 5 has the session read it. A confirmed bug or security problem also gets an inline comment, at most 5 per review. Settle those like any other [review thread](#review-threads).
- **What it skips.** Drafts, the Changesets version PR, PRs from forks, and PRs that change only docs (`.md` files, `docs/`, `apps/docs-site/`). A PR opened with the Actions `GITHUB_TOKEN` starts no workflow, so it gets no review either.
- **It never blocks a merge by itself.** It isn't a required check, and its check stays green when the review fails. A failed checkout still shows red. An unresolved inline comment holds a PR back, and `queue-pr.sh` waits for a running review.
- **Run it again.** Press "Re-run jobs" on the run's page, or run `gh run rerun <run id>`. `gh run list --workflow claude-review.yml` lists the ids. `gh workflow run` doesn't work here, because the review needs a PR.
- **Permissions.** `contents: read` and `pull-requests: write`. Claude can read the checkout, except `.git`, and post inline comments. It has no shell.
- **Secret.** `CLAUDE_CODE_OAUTH_TOKEN`, so reviews use the Claude subscription of the person who made it. Make one with `claude setup-token`, then store it with `gh secret set CLAUDE_CODE_OAUTH_TOKEN`. It lasts a year.

## Check-in

From the folder of workspaces, the `check-in` skill shows each workspace waiting on you and relays your answer, and ships merged PRs as it goes. [The foreman's workspace](foreman.md#the-courier-pattern) covers how the answer travels.

<details>
<summary>How it works</summary>

The `check-in` MCP tool (behind the plugin's `check-in` skill) reports PR and release state for every workspace the label filter keeps, so the root session sees a release without anyone announcing it.

Its `gates` are the files waiting on a person. One kind is an ICM stage output whose first status line reads `status: proposed` (`decisions.md`, `spec.md`, `review.md`, a bugfix `fix.md`). The other is a PR file (a `pr-*.md` whose frontmatter has `repo:`, `branch:` or `adopted:`) at `status: draft`. Any other `pr-*.md` is an ordinary output, and the `pr` steps skip it with a warning. When the person approves one at check-in, the `check-in` skill in the werkmeister plugin flips that line itself with the check-in note, then tells the workspace session to re-read it. The session acts on the file, so the person answers once.

Before it reports, it ships merged PRs: for each kept workspace with a `merged` PR file it runs the `pr status` pass without `gh`. The rule is the one in [Ship detection](#ship-detection-registry-repo): `git fetch --tags`, then `git tag --contains <merge_sha> --list <release_tag>`. It records `release`, moves the issue and commits the record as `pr status` does. Open → merged stays with `pr status` and the callback pass. A version-bump PR that merged before the changesets release job published its tag stays `merged`. It takes the callback lock above and skips the pass while another one holds it. A PR it ships still gets its callback message from the next pass.

| Field | Holds |
|---|---|
| `workspaces[].lifecycle` | the workspace's [state](#states), read after that pass |
| `workspaces[].prs[]` | one per PR file: `repo` (its worktree dir), `url`, `status`, `release` (the tag that shipped it, or null) |
| `readyToClose` | lifecycle `shipped` or `abandoned` and no Claude turn working. Listed whether or not the transcript moved, and never also in `candidates`. A workspace the label filter dropped is not listed. |
| `workspaces[].paused` | true while the workspace is [paused](#pause-and-resume). A paused workspace is never in `candidates` or `readyToClose`. |
| `release` | null until every workspace the label filter kept under `focus` is merged, shipped, abandoned or closed out and one merged PR waits for a release tag. Then, per repo, its open `changeset-release/main` PR (`versionPr`: `url`, `ci`, `changesets` lines, `unlisted` wave PRs) or null with `error`. Nothing merges it: the check-in skill asks the person. |

The skill asks the person before `werkmeister workspace close` ([Close-out](#close-out)).

</details>

## Containers after a PR

A workspace's containers stop once its PR opens cleanly, when it merges, and after 30 minutes with nothing using them (`overrides.idle_stop_minutes`; `0` turns this off). Stopping keeps the containers, slot and volumes; `werkmeister feature up` brings them back.

<details>
<summary>How it works</summary>

A workspace's feature containers stop at these points. Stopping keeps the containers, the slot and the volumes, and `werkmeister feature up` brings them back. Shared infra is never stopped.

- `werkmeister pr open`: once a pass opens a PR and nothing in it failed. If any file failed its gate or push, the containers stay up so the session can fix it. A session woken for a CI fix runs `werkmeister feature up` before it re-gates.
- `werkmeister pr status`: when a pass records a PR as merged or shipped. While a gate runs in the workspace it leaves them up and says so; the idle reaper stops them later.
- The idle reaper: `werkmeister internal reap <minutes> [feature]` stops each feature that nothing has used for that many minutes. Without `[feature]` it covers every workspace. Something counts as use when:
  - a Claude session in the workspace is busy, or became idle less than N minutes ago (an open session that has sat idle longer does not keep the containers). A session waiting on a person's answer (a question or plan prompt) for N minutes or more does not count while another feature waits for capacity: its containers stop and the line reads `stopped (waiting on a person ≥ N min, others queued)`. With nobody queued it keeps them. A tool-permission prompt is not waiting on a person, however long it is open: it is mid-turn, often on a `docker exec` into these containers, so the session stays busy and keeps them, as preemption does;
  - a container started less than N minutes ago;
  - a "continue" (a capacity grant's or Resume's) left in `.werkmeister/resume-nudge.json` less than N minutes ago is still waiting there, and a session is open: the line reads `kept (continue not yet delivered)`. The workspace's own session takes it as a prompt at its next band poll (about 15 s) once no turn runs, and its turn then counts as use;
  - the gate ran a `docker exec` less than N minutes ago (it touches `.werkmeister/last-exec`). A gate that is stopped (Ctrl-C, `kill <pid>`, a stopped background job) removes that file, and the row it was running in the container ends with it, on `kill -9` too.

Every PR callback pass (the werkmeister mod's 10-minute timer and `werkmeister pr watch`) ends with one reaper pass, using N from `overrides.idle_stop_minutes` in `~/.werkmeister/config.yaml`. The default is 30, and `0` turns the reaper off. The pass takes its own lock, `~/.werkmeister/idle-stop.lock`.

A `docker exec` typed by hand in a terminal outside Claude is not seen.

When `pr gate` or `pr open` fails only because a container could not get capacity (and the rows that then found no container), the gate reads `retry later (no capacity)` instead of `FAILED` and the command exits 75. Its starts together wait 30 minutes first, or 4 hours with `--detach`. Rerun it; nothing about the change failed. The rows that passed are kept in `.werkmeister/logs/gate-rows-<worktree>.json`, and the rerun skips them while the files, the base and the commands stay the same. It still runs `format:`, and outside `--tests` the tests of this workspace's api and web services, whose baseline rows need them up. The same holds when free memory is under `budget.free_memory` before the gate starts anything: a `memory` row, `retry later (low memory)`, exit 75. And when Docker drops under a row, even if it is back by the time the row ends, or a start fails while Docker is still down: the row names Docker and its error, `retry later (Docker dropped)`, exit 75. Wait until `docker info` answers, then rerun.

`pr gate --detach` and `pr open --detach` survive the session that starts them. Claude Code stops a background job by signalling every process descended from it, and does that by itself when the machine runs low on memory. A detached run is started by a shell that exits at once, so it has no parent in the session. The command itself only follows the run's log (`.werkmeister/logs/detached-<command>.log`) and returns its exit code. When the command is stopped, the same command given again follows the run still going; once that has ended, it starts a new one. `kill <pid>`, with the pid the command prints first, stops the run. One that gives up waiting for capacity names the rows it did not test, in its log and to the workspace's open session. The session's `CLAUDECODE` is passed on, so what a gate refuses to an agent it refuses to a detached one.

`auto_stop` (a SessionEnd hook, `werkmeister internal session-end`) is on by default for `autonomous` workspaces. It skips a workspace whose whole start waits for capacity: its containers are already stopped, and the stop would take it out of the queue. It also skips a workspace whose PR gate is running, a detached one included. A passing `pr gate` leaves its containers up for `pr open`, so the idle reaper stops them after 30 minutes, or nothing does when `overrides.idle_stop_minutes` is `0`. Set `auto_stop: false` in `.werkmeister/workspace.yml` to turn it off.

</details>

A grouped PR covers several tickets in one workspace and one PR. Give the member keys (the lead is `issue_id`) before the run starts: `--group SW-2,SW-3` on `werkmeister workspace new` or `werkmeister workspace init`, the create form's **Grouped PR members** field, or `WERKMEISTER_GROUP`. Each lands in `.werkmeister/workspace.yml` as `group: [SW-2, SW-3]`; editing that by hand and rerunning `werkmeister workspace init` works too. The ICM build stages then commit once per ticket and review the range `origin/main...HEAD`. `propose` keeps the per-ticket commits, asks for rebase and merge rather than squash, and checks each member reads Done after the release ([Issue status](#issue-status) moves them with the issue). Since every member ships as Done with the PR, `werkmeister pr gate` warns about a member whose key is in no commit subject in `origin/<base>..HEAD`. Take it out of `group:` and move it back to To Do with the `werkmeister issue update` line the warning prints. Init rewrites the stage contracts, so set `group` before stage work begins.

## Pause and resume

`⏸ Pause` on a card (or `werkmeister feature pause`) frees the host's CPU by freezing a workspace's containers and its agent; `▶ Resume` (`werkmeister feature resume`) carries on where it stopped.

<details>
<summary>How it works</summary>

`⏸ Pause` on a card (or `werkmeister feature pause`, the `pause` MCP tool) takes a workspace's load off the host without losing its place:

- It writes `.werkmeister/paused.json`: when, the containers that were running, and whether the agent was mid-turn.
- While that file exists, the agent-state hook ends the session's turn at its next tool call and blocks new prompts, from the person or from claude-send, PR callbacks and check-in. A tool call already running finishes first.
- It then runs `docker pause` on each of those containers, `<feature>-werkmeister-install` included. CPU is freed at once; memory is kept.

`▶ Resume` (`werkmeister feature resume`, `resume`) unpauses exactly the recorded containers, starts any that were stopped meanwhile (■ Stop or the idle reaper), and deletes the record. When Pause cut a working turn it also tells the session `Workspace resumed by the person. Continue where you left off.`:

| Session | How it continues |
|---|---|
| no live `claude` process, its last mode `auto` | sent through claude-send, in `auto` with the autonomous deny rules |
| no live `claude` process, any other mode | not sent: a headless turn can't ask for approval, so resume prints `open the session to continue (claude --resume <id>)` and the session gets it on its next prompt |
| a live Desktop session | the Workspaces pane sends it within one poll |
| a live terminal or VS Code session | not sent; say "continue" there |

`up` and `restart` refuse while a workspace is paused. `stop` keeps the pause. `down` ends it.

</details>

## Issue status

The workspace's issue moves by itself: In Progress when the workspace is created, so another machine's next wave leaves it out, In Review when the PR opens, Done when it ships, with a short comment at each move. Rename the statuses with the project's `issue_statuses` in `~/.werkmeister/config.yaml`.

<details>
<summary>How it works</summary>

The workspace's issue (`issue_id` in `workspace.yml`) moves by itself as the work does. Each move happens at one lifecycle point and posts a short comment naming its trigger. In a grouped workspace (`group:` in `workspace.yml`) every move covers the issue and each member, with the same comment; a member already past the target is left alone, as the issue is.

| Lifecycle point | Point | Jira (default) | GitHub (default) | Comment |
|---|---|---|---|---|
| Workspace created: `werkmeister workspace new`, the create form, the MCP `create-workspace` tool and `/next-wave`, after the workspace is set up (a create that fails moves nothing) | `in_progress` | `In Progress` | label `status: in progress` | `Workspace <name> created on <machine>.` |
| First stage or phase starts: `werkmeister issue start`, run by ICM's first stage contract and JIT's `w9r-research` | `in_progress` | no change once create moved it (cycle time starts here); moves the issue of a workspace created before create moved it | the same | `Work started: stage 01_research in workspace <name>.` when it moves |
| `werkmeister pr open` | `in_review` | `In Review` | label `status: in review` | `PR opened: <url>` |
| A review asks for changes (`pr status`: `reviewDecision` or a latest review `CHANGES_REQUESTED`) | `in_progress` (back) | `In Progress` | label `status: in progress` | `Changes requested: <url>` |
| The changes-requested review clears while the PR is open | `in_review` | `In Review` | label `status: in review` | `Back in review: <url>` |
| PR closed without merging, and no other PR open | `in_progress` (back) | `In Progress` | label `status: in progress` | `PR closed without merging: <url>` |
| Every PR merged | `merged` | no change | no change | `Merged: <url>` |
| Shipped: every PR settled, one shipped (release tag contains the merge, or merged where `ship: merge`) | `done` | `Done` | close as completed | `Shipped: <release> — <url>` |
| `werkmeister pr open` for a follow-up after the issue is Done | — | no change | no change | `Follow-up PR opened: <url>` |
| `werkmeister workspace close` | `done` if not already | `Done` | close if still open | `Shipped: …` |
| `werkmeister workspace close --no-pr "<reason>"` | `done` if not already | `Done` | close if still open | `No PR needed: <reason>` (posted even when already Done) |
| `werkmeister workspace abandon "<reason>"` | `abandoned` | `Done` | close as not planned | `Abandoned, not shipped: <reason>`, then `Post-mortem: postmortem.md on branch <record branch>` when it exists |
| `werkmeister workspace abandon "<reason>" --keep-open` | — | `To Do` | `status:` labels removed, left open | the same |
| Spike | `done` at close-out | `Done` | closed | `Shipped: no PRs` |

`pr status` runs by hand and in every PR watch pass, so the ship move needs no person.

**Config.** One map on the project in `~/.werkmeister/config.yaml` (`projects.<name>.issue_statuses`); each value is a Jira status name, a GitHub label, or `null` to skip that point:

```yaml
projects:
  acme:
    issue_statuses:
      in_progress: In Progress
      in_review: In Review
      merged: null
      done: Done
      abandoned: Won't Do
```

The workspace's project is the one in `project:` in its `workspace.yml` (see [Configuration § Projects](configuration.md#projects)); a key the map leaves out takes its tracker's default.

A key left out takes its default (table above). The flat keys `issue_progress_status`, `issue_review_status` and `issue_done_status` set `in_progress`, `in_review` and `done` when the map doesn't name them. On GitHub, `closed` / `done` / `completed` closes the issue as completed, `not planned` closes it as not planned, and anything else is a label.

**Rules.**

- **Forward only.** The issue's position comes from Jira's status category (`new` / `indeterminate` / `done`) and status name, or GitHub's open/closed state and `status:` label: new < in progress < in review < merged < done. A move applies only when it is ahead of that, apart from the two backward moves to `in_progress` above, which never leave done. Re-running init, a stage or `pr open` never drags an issue back. An issue that can't be read is not moved: the read is tried twice, then the warning line gives each failure (Jira's HTTP status, a network error, `gh`'s error) and the `werkmeister issue update <ref> --status … --comment …` command that makes the move by hand.
- **One status label on GitHub.** Adding a `status:` label removes the issue's other `status:` labels, and creates the label if the repo lacks it.
- **Refusals warn.** No transition, no credentials, a status missing from the workflow: the move prints a warning naming the configured status and, for Jira, the transitions available, and the stage, PR open or close-out carries on. For a Jira status the workflow lacks, `pr open` prints `issue <KEY> not moved to "In Review": <KEY> has no transition to "In Review" (available: To Do, In Progress, Done)` and opens the PR.
- **Checked ahead.** `werkmeister machine config --check` reads each Jira project's statuses (`GET /rest/api/2/project/<KEY>/statuses`) and its `board`'s columns, and fails on each `issue_statuses` value or `board.ready` column Jira lacks, listing the ones it has: set the point to one of them, or to `null` to skip it. `werkmeister infra connect` and `werkmeister project add` print the same lines without failing. Without the site's API token, or when Jira can't be read, the check is skipped with a line saying why.

</details>

## The PR guard

Inside a workspace, `gh pr create` and the GitHub MCP's `create_pull_request` are refused with a pointer to `werkmeister pr open`, so no PR skips the gate. [Guardrails](guardrails.md) compares it with the other agent guardrails.

<details>
<summary>How it works</summary>

Every workspace's `.claude/settings.json` gets one managed PreToolUse hook, `werkmeister internal pr-guard`, with matcher `Bash|mcp__.*create_pull_request`. It is installed by `werkmeister feature up` / `init-workspace` for both strategies.

- Inside a workspace (any folder under one holding `.werkmeister/workspace.yml`), it denies `gh pr create` in Bash and the GitHub MCP's `create_pull_request`. The deny message points to `werkmeister pr open`.
- It matches a real invocation: `gh pr create` at the start of a statement (after `;`, `&&`, `|`, `(`, `$(`, a newline, env assignments or `env`/`command`/`exec`). The phrase inside quotes, a heredoc body or a grep pattern is allowed, so a `gh issue create` whose body quotes it goes through. A call hidden in a `bash -c "…"` or `eval` string isn't inspected either; the guard steers skills, it isn't a security boundary.
- This is what stops `/create-pr`, `superpowers:finishing-a-development-branch` or a raw `gh` call from opening a PR on the wrong repo or skipping the gate.
- `werkmeister pr open` runs `gh` itself, not through the Bash tool, so the guard never sees it.
- The same hook refuses shell edits of code and restores over uncommitted changes: [Guardrails, Shell edit guard](guardrails.md#shell-edit-guard).
- It also refuses a `docker run` or `docker create` that hands the new container the Docker socket: [Guardrails, Docker socket guard](guardrails.md#docker-socket-guard).
- When a deny rule for a git option (`git *--output*`) refuses a command, it names the rule and the text that matched: [Guardrails, Autonomous allow and deny rules](guardrails.md#autonomous-allow-and-deny-rules).
- The `werkmeister:workspace-pr` skill and the `w9r-pr` skill steer toward the right path before the guard has to fire.

</details>

## Close-out

`werkmeister workspace close` is the only way to end a workspace. A post-mortem comes first; then it has two outcomes.

### Post-mortem

Every close-out, shipped or abandoned, needs `postmortem.md` at the workspace root. The werkmeister `postmortem` skill writes it with you: it gathers the run's problems, agrees a change for each, and acts on them.

<details>
<summary>How it works</summary>

Lessons found mid-run (say, a CI failure on a typecheck the listed test commands never ran) are lost with the workspace unless someone asks for them on purpose. So every close-out, shipped or abandoned, needs `postmortem.md` at the workspace root. The werkmeister `postmortem` skill writes it, and every route to close-out points there first (the ICM `AGENTS.md` row and propose/spike checks, `pr-rules.md` rule 7 for ICM and JIT, `w9r-pr`, `workspace-pr`).

1. **Gather** the run's problems. From each PR file's `url`: failed checks, Auto-fix commits and change-requesting reviews. From the tracker: issues filed from the workspace (their bodies name it). From the stage outputs or JIT notes: deviations, FAIL rows and every `left:` row in the run's `review.md` files. From the session transcripts: gate failures and the person's corrections.
2. **Agree** a change per problem: the agent proposes what could have been done differently, and the person accepts, edits or rejects it. A problem becomes a ticket only when it cost real time (an extra gate run, a fixup, a person's time) or has happened before. One-off friction becomes a known issue: an issue in the project's `known_issues` Jira project ([Projects](configuration.md#projects)), else a row in the known-issues file. The agent searches both first: a match means it has happened before, so it is filed, and the known issue is closed or the row replaced with the new key. `/triage` audits both each week, removing fixed ones and filing repeats once the person approves.
3. **Triage** each `left:` row, one question per row: file it (the issue names the workspace and its PR), record it as a known issue (as in step 2), or drop it with a reason. The known-issues file is in the folder that holds the workspace. Review findings deferred at the build stage are otherwise lost with the record branch.
4. **Record** one row per problem: problem, source, cause, agreed change, action; and one row per `left:` row with its decision and link or reason. A run with no problems and no `left:` rows records `Problems: none` and asks nothing.
5. **Act** on each accepted change, and name it in the row. Rank the actions: pick the highest one that makes the lesson reach every installation of werkmeister.
   1. **Shipped change, through an SW issue** (bug, feature or task): a code, skill or generated-text change. A change to `_shared/` or another generated file belongs here too, since the workspace's copy is regenerated and removed at close-out.
   2. **Standards edit**: a property the code must have. It goes by PR to the standards repo, never onto its `main` ([which home a rule gets](code-style-guide.md#standard-skill-contract-or-check)): `werkmeister standards edit`, then `werkmeister standards pr`. Close-out refuses while the edit is not published.
   3. **Memory entry, only for one person's own preferences,** such as their PR rules. It lives in Claude Code's auto-memory on one machine (`~/.claude/projects/<project>/memory/`), in no repo, and never ships with werkmeister, so no other developer or machine sees it. Never use it for a lesson about how werkmeister works.

   **Already enforced by `<check>`** (for example `name:check`) is also an action when a shipped check already catches the problem: confirm it does, name the check, and file nothing.
6. **Commit** `postmortem.md` on the record branch; `werkmeister workspace close` pushes it. The handoff also stages it by name, as it does `closeout.md`.

Without `postmortem.md`, close-out refuses before it changes anything: an unshipped workspace hears the ship refusal first, and with `--abandon` the PR files stay as they were. `--skip-postmortem "<reason>"` (MCP `skip_postmortem`) closes out without one, only when the person says to, and the reason goes in `closeout.md`. A retry of a `closed-out` workspace isn't checked again. The pane's and VS Code's buttons have no skip: they show the refusal, which says to ask Claude to close out.

</details>

### What close-out does

`werkmeister workspace close` closes the issue if shipping hasn't, writes `closeout.md`, pushes every branch, removes the workspace and deletes the merged branches. `werkmeister workspace abandon "<reason>"` ends work that won't ship the same way and keeps every branch.

<details>
<summary>How it works</summary>

**Shipped.** Without `--abandon`, it refuses unless the workspace is `shipped` or `abandoned`. A `spike` with no PR files is also allowed, and so is `closed-out` (a `closeout.md` exists but the removal failed), which retries. Then, in order:

1. **Issue.** The safety net: if the workspace has one and it isn't already done (shipping normally moved it), move it to `done` ([Issue status](#issue-status)). The comment names the release and PR. A tracker refusal is a warning in the output and in `closeout.md`; close-out goes on.
2. **Record.** Write `closeout.md`: one row per PR (repo, URL, status, merge SHA, release, reason), the issue line, and `Post-mortem: postmortem.md` (or `Post-mortem skipped: <reason>`). Beside it, `logs/werkmeister.jsonl`: the workspace's log plus this run's lines from the machine log ([Logging](logging.md)).
3. **Remove.** `removeWorkspace`, the internal step: commit tracked changes and push every branch (the record branch now carries `closeout.md`), `werkmeister feature down`, reload the proxy, delete the directory, prune the worktrees. If any push fails, nothing is deleted. It first checks that each code folder's `.git` is the workspace's own worktree of a repo under the repos root. Close-out makes the same check before it moves the issue. A standalone clone, a replaced `.git` or another workspace's branch is refused before anything is committed, pushed or deleted: push what you need from it by hand, move or delete the folder, and close it again. On a Linux host, files the containers wrote as root are first given back to you: a throwaway container in one of the workspace's own images runs `chown` on the workspace folder. If that fails, nothing is deleted, and the error names the `sudo chown` command to run before closing it again. Untracked files never go on a branch: they are saved to `handoff/<workspace>/<repo>.tgz` in the werkmeister home, and the output lists them with each handoff commit's `--stat`. A code worktree left on a detached HEAD (its branch deleted after the merge) is passed when it is clean, has no untracked files and holds no commit missing from origin's default branch. The output says it had nothing to hand off.
4. **Branches.** Delete each merged code branch locally, and on origin if it is still there (GitHub's "delete branch on merge" may have done it already). An `adopted` PR's branch was never the workspace's, so it is kept. The record branch is kept.

**Abandoned.** `werkmeister workspace abandon "<reason>" <name>` ends a workspace whose work won't ship. The reason is required.

1. Every unsettled PR file becomes `abandoned` with the reason.
2. The issue gets a comment, `Abandoned, not shipped: <reason>` and, when `postmortem.md` exists, the record branch it is pushed on, then moves to `abandoned` (Jira: Done, since its default workflow has no Won't Do; GitHub: closed as not planned; `null` comments only). `--keep-open` (MCP `keep_open`) moves it to To Do instead (GitHub: left open with the comment and its `status:` labels removed), so it is back in the next wave's list, for work parked to retry later. An issue already Done gets the comment and stays. A refusal, or a tracker it can't reach, is a warning line: the close-out carries on and keeps every branch.
3. `closeout.md` records the reason and the post-mortem line.
4. Remove, as above, except that a code branch with no commits of its own is not pushed (it would hold only the handoff commit). Its handoff commit is saved as `handoff/<workspace>/<repo>.patch` instead, so no work is lost.
5. Every branch is kept.

The `abandoned` PR status is the record of this, not a second way in. A workspace whose PR files are already all `abandoned` closes out the same way without the flag.

</details>

### Sessions

Close-out archives the workspace's Desktop sessions and lists the terminal sessions still open there, for you to `/exit`.

<details>
<summary>How it works</summary>

Close-out cleans up the workspace's Claude sessions:

- **Desktop sessions.** The pane and the `close-out` MCP tool (through the werkmeister plugin) call `archive_session` on every desktop session whose cwd is in the workspace. The desktop app may refuse some, such as a pinned session, the one on screen, or an archive you declined outside auto mode. Each refusal is reported as "left open"; it doesn't fail the close-out. The CLI and VS Code can't reach the app, so they tell you to archive these from the sidebar.
- **Terminal sessions.** `claude` running in a terminal can't be archived from outside. Every surface lists those still open in the workspace (`terminal session: pid … on ttys… in <dir> — /exit it`) so you can exit them.

</details>

## Spikes

A spike (`01_questions`, `02_findings`) has no propose stage. Its PR files, when it has any, live in its last stage's output: `stages/02_findings/output/pr-<repo>.md`, and its `_shared/pr-rules.md` says so.

- **No repo deliverable.** No PR file. When `findings.md` is recorded where it is needed (the next workspace's brief, or the issue), `werkmeister workspace close` removes the workspace.
- **A repo deliverable** (e.g. a write-up in `docs/research/` "opened as a PR"). The findings stage commits it on the code worktree's branch and writes `pr-<repo>.md` at `status: draft`, with an acceptance table and `skip_exercise: <reason>` when there is nothing to exercise. The person sets `status: approved`, `werkmeister pr open` runs the gate and opens it, and close-out follows the normal PR path: it waits for the PR to ship. `werkmeister pr adopt` writes the file there too.
