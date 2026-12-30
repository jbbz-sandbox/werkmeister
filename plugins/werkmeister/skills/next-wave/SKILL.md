---
name: next-wave
description: Use when the person wants the next batch of tickets from a project's tracker (Jira or GitHub issues, or its board) turned into feature workspaces and started — "pull another wave", "next wave", "/next-wave", "create workspaces for the open tickets", "start the ones that are safe to run autonomously".
---

# next-wave

Turn a project's open tickets into a set of workspaces that can run **at the same time without stepping on each other**, mark each one autonomous or interactive, and start them as Claude Code sessions with Remote Control on. The root session plans and starts; it never does a ticket's work itself.

No UI: don't call the werkmeister MCP tools that render the workspaces dashboard (`list-workspaces`, `status`, `open-workspaces-ui`). Everything here comes from Jira, `gh`, `git` and the `werkmeister` CLI.

## 0. Bring the CLI current (wave start, from the root only)

First, release the last wave (SW-1229): call the `check-in` werkmeister MCP tool (the one MCP call here; it renders no UI, and it marks the last check-in, so the next `/check-in` reports only transcripts that moved after this call). If its `release` is not null, the last wave merged but has not shipped: show it and ask exactly as the check-in skill's **Release** block says, never merging or queueing it yourself, and pull no new tickets until the person has answered.

Before any create: bring the CLI to the latest release, or main on the dev link (`install-check`'s `check.sh --pull`), then run `werkmeister registry sync`. Note the old version or commit for rollback. `check.sh --pull` also records the wave's start commit, so mid-wave `issue start` runs don't read the link as stale when main moves (SW-1261). Do it only here, at the start of the wave: never between staggered starts or after a merge mid-wave, and never from a feature workspace session, since it changes contracts under running workspaces.

**Place what filing left (SW-1588).** `issue create` sets a new ticket's component and rank, and may add it to a group. Check the tickets created since the last triage, so the wave can start without a full `/triage`. `S="${CLAUDE_PLUGIN_ROOT}/skills/triage"`; the triage skill's step 0 gives `$ARGS` and the credentials. A project with no `board:` skips this.

- Run `python3 -I $S/report.py $ARGS --unplaced`. It lists only the new To Do tickets that still need something, each with why, then the board order. It never records the last-triage mark. `0 new tickets to place`: go on, and say nothing about it.
- For every line, propose a component, a position and, with `next_wave.machine` set, a machine, by the triage skill's step 3 rules. A ticket whose group lead started without it leaves that group: place it alone, or in another open group. Show one table: `Key | Summary | Component | Position | Group | Machine | Why`.
- Ask **one** question for all of them, never one per ticket: apply the table, change some of it, or go on without placing them. Nothing is written before the answer.
- Apply the approved table with the triage skill's step 5 (`apply.py`; on GitHub its `gh` calls). The plan's `order` is the printed board order with only the approved tickets moved. Then run `--unplaced` again and show what is left. Never pass `--verify` or `--mark` here: this isn't a triage, and the next one must still see these tickets as new.

**A wave on several machines (SW-1577)**, only when `next_wave.machine` is set (`werkmeister machine config` prints it):

- Every machine builds the CLI from the same `main` commit. After the rebuild and before the first create, show this machine's (`git rev-parse HEAD` in the werkmeister checkout) and ask the person whether the other machines show the same one.
- The wave has one release, once every PR from every machine has merged. `/check-in`, its `release` included, sees only this machine's workspaces: ask the person whether the other machines' PRs are merged before the release goes out.
- Run `/check-in` on each machine.

## 1. Read the tickets

- Open tickets, in priority order. `werkmeister issue ready --project <name> --json`, which lists the project's board's ready column in board rank when the project has a board, else the scope's open issues (users guide § Projects). With no projects, say so and point at `werkmeister project add`. For Jira REST calls of your own, `eval "$(werkmeister project env <name>)"` first for `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN`. In Progress and In Review tickets are left out either way: creating a workspace moves its ticket to In Progress, so another machine's workspace already holds them. Then `werkmeister issue view <ref>` per ticket for its description and comments. Read the summary and description of each; the description decides the classification below. Keep this order: it decides who goes first in step 3.
- Machine labels: with `next_wave.machine` set, `issue ready` has already left out the work labelled `wave-<name>` for another machine, and says on stderr how much. Never add it back. A ticket's `labels` are in the JSON; step 3 asks about the ones with no machine.
- Wave plan: with `next_wave.machine` set, read `next-wave-plan.md` in the workspaces root (`paths.workspaces_root`), the one plan `/triage` writes for all machines. Its `Start on <this machine>` table is the wave, in that order, and its `Waits` rows are deferred with their reason until what they wait for has happened. An overlap it says the person allowed is not asked again. It only narrows the wave: never start a ticket `issue ready` left out, and still run steps 2 and 3 on the ones it lists. A ticket in neither table was filed later: defer it and name it. No file, no section for this machine, or no ticket left to start in that section (each one is closed, already in a workspace, or left out by `issue ready`): say which, and plan from the tracker as below, tickets in neither table included. While the file exists its `Waits` rows hold there too: a ticket in one is still deferred until what it waits for has happened.
- Links: `werkmeister issue view` prints none. On Jira read every ticket's in one call, `GET /rest/api/3/search/jql?jql=key in (<refs>)&fields=issuelinks&maxResults=100` (URL-encode the JQL); on GitHub use the "blocked by" relationships and the refs in the body. An `is blocked by` link to a ticket that isn't Done makes the ticket **Blocked**, whatever its description says.
- Already in flight: `werkmeister workspace list` (the CLI, a plain table of workspace, issue and labels) — any ticket that already has a workspace is not in this wave.
- Recently merged: `gh pr list --state merged` — a ticket that "waits for X" is unblocked only if X is merged (or released, if it says so).

## 2. Classify every ticket

| Bucket | Signals | This wave? |
|---|---|---|
| **Not code** | buy a domain, legal/attorney, CLA app install, trademark search, research or launch write-up | No. List it as manual. |
| **Blocked** | an open `is blocked by` link; "after the deprecation period"; "after X merges"; "N release(s) after X ships" (blocked until N releases after the one containing X are published: check the package's tags); or needs a ticket in this wave or already in flight | No. Name what it waits for. |
| **Other repo** | the change lives outside the repo the wave targets | No, unless the person asks; then interactive. |
| **Autonomous** | mechanical or well-specified, verifiable with unit tests and mocks, no live infra, no decision left to the person | Yes, `--autonomous` |
| **Interactive** | touches the person's machine state (crontab, `~/.claude`, real `~/.werkmeister`), needs a live cluster / Telepresence / a real tracker to verify, or leaves a design choice to the person | Yes, interactive |

Model tier per ticket: `--model mid` for mechanical work (renames, lint/tsc fixes, license files, doc sweeps); `--model frontier` (the default) for design or bug-hunting; `small` only for one-line mechanical edits; `advanced_frontier` only when the person asks. `~/.werkmeister/config.yaml` `models:` maps each tier to a model (`werkmeister machine config` prints it).

## 3. Pick the wave: no two tickets in the same files

**Groups first.** Triage groups tickets that change the same text or files under a lead. The lead carries a comment starting `Grouped PR (triage …)` that lists its members, and each member "relates to" the lead. Fold every open member into its lead: the group is one candidate, ranked where the lead is, whose files are the union of its members' files. A member is never a candidate on its own, even when its lead is blocked or deferred (then the whole group waits). A Done member drops out. If a member was later moved under another lead, the newest comment wins. Don't make new groups here; that is the `werkmeister:triage` skill's job. A member that renames or moves code across 10 or more files gets a workspace of its own, or goes last in the group's starting prompt (SW-1337). A group from before SW-1422 can mix work types (a Bug lead with Task members, or the reverse): it runs under the lead's type (step 4's `--work-type`); tell the person and point them at `/triage` to split it.

List the files and functions each candidate's ticket names, plus the files `git grep` finds the functions defined in. Compare every candidate against the others **and against tickets already in flight** (their workspaces from `werkmeister workspace list`), in priority order. Two tickets overlap, and never run side by side, when (SW-1531):

- **Same code:** they name the same file or function, even when they change different parts of it or one only mentions it. Shared test files and CHANGELOGs never count. The higher-priority one starts (on a tie, the one that unblocks more).
- **Docs and the change it documents:** one is a docs ticket, and its text names the other or a "relates to" link joins them, and the other is starting in this wave or in flight. The docs ticket waits, even when it ranks higher or they also name the same file, so settle the other tickets first. An open ticket that isn't starting doesn't hold it.

When one of the two is already in flight, the candidate waits, whatever its rank or kind. The one that waits is deferred to a later wave, after the other merges. The wave table's `Overlap` column (below) and the deferred list name the reason: the shared file or function, or `documents <ref>`.

### Impact overlap (SW-1250)

Then check what each candidate reaches, not only what it names. A candidate's impact set is the files on its triage `Touches:` comment (a group's is the union of its members'). Only for a candidate without one, and only when the Graphify MCP is connected, call `graphify_impact` on the symbols it names (every call in one message). An empty answer is not proof of no overlap: the graph misses imports across packages, so fall back to `git -C <repo checkout> grep -l <symbol> origin/main`, as triage does.

Two candidates whose impact sets share a file (test files and CHANGELOGs excepted), or a candidate and a workspace in flight, never start as separate parallel workspaces. Members of one triage group are already one candidate (**Groups first**, above), so they never overlap each other here; an overlap between separate candidates is **sequenced**: the higher-ranked one starts and the other is deferred to a later wave, naming the shared file. Don't make a new group here: that is triage's.

Show each overlap in the wave table (an `Overlap` column: the shared file and `sequenced`) and each sequenced ticket in the deferred list. Tickets with no overlap start as before. No Graphify MCP connected: still compare the candidates that have a `Touches:` comment, and use the `git grep` fallback above for the symbols the others name; write `impact check partial: no Graphify MCP` above the wave table, not "skipped", and run the rest of next-wave unchanged.

### Unassigned leads (SW-1577)

Only when `next_wave.machine` is set. Each candidate left in the wave (a group's lead, or a ticket in no group) should carry exactly one `wave-*` label, this machine's. First drop the members of another machine's group: triage labels only the lead, so when the lead was left out, its members still show here, with no label or with an old one of their own. For each candidate that leads no group, labelled or not, read the open tickets it "relates to" (step 1's links; on GitHub, the issues that mention it) with `werkmeister issue view`: when one's newest `Grouped PR` comment names the candidate, it is a member and goes where that lead goes, never a candidate here. Then, for the ones left with no `wave-*` label or with several, ask the person one question that names them all: start them here, or leave them for `/triage` to label.

### Assign the wave, before any create (SW-1304)

Once the wave is settled, and before the first `werkmeister workspace new` in step 4, give every ticket in it to the person running the wave: each group lead and every open member folded into it (the union above), not just the leads. A Done member already dropped out.

```bash
werkmeister issue assign <every lead and open member, space-separated>
```

One call. It works on Jira and GitHub refs alike, resolves the signed-in user, and reads each issue's `assignee` back to confirm the write. A ticket someone else already holds is reported (`kept`) and left alone: never reassign it. Never check with JQL `assignee = currentUser()`: the search index lags the write by a few seconds and reads 0 right after. If a ref fails, fix that and rerun; the verb skips what is already yours.

Show the person the wave as one table — ticket, autonomous or interactive, model, assignee, overlap, reason — plus the deferred list with a reason each. The assignee is you, or the other person's name for each ticket the verb kept. Then create without waiting unless they object.

## 4. Create the workspaces, one at a time

One `werkmeister workspace new` per ticket, **in sequence** (they share source repos), in the background:

```bash
werkmeister workspace new <slug> --issue-id <ref> --repos <repo> \
  [--services <only what the ticket says to run or measures>] --work-type <feature|bugfix|refactor|spike> \
  --labels focus [--group <member keys>] [--autonomous] [--model <tier>]
```

- `--work-type` comes from the lead ticket's issue type: Task or Story → `feature`, Bug → `bugfix`. Use `refactor` or `spike` only when the person asks for it or the ticket itself says so. A GitHub-issues project has no issue type: a `bug` label → `bugfix`, anything else → `feature`.
- Before the first create: the code checkout the CLI runs from is on an up-to-date `main` and rebuilt (`pnpm run build` at its root; the plugin's MCP server runs `apps/werkmeister-mcp/dist`).
- A group gets one workspace, for its lead: `--group <member keys, comma-separated>`, so the ICM contracts render the grouped PR (one commit per ticket). Its starting prompt names every member and says to close the members when the PR ships. Check that `group:` appears in its `workspace.yml`.
- List only the services the ticket says to run (usually none), and any service whose container the ticket measures or exercises (memory, cold build or gate timings, its runtime): without it `werkmeister feature up` starts nothing and the run measures in a throwaway container (SW-280). The gate starts each touched service's container that isn't running and stops it again (SW-34, SW-336; a passing `pr gate` leaves it running for `pr open`, SW-1046), so zero services is fine for a plain code change. Every listed service is a container plus an install and build on `werkmeister feature up`, so extra ones cost real CPU (SW-28).
- Batch check each one: the workspace dir holds `.werkmeister/issue.md` and `AGENTS.md` has a `## Issue` section.
- The CLI writes `starting_prompt` from the ticket. When you edit one by hand, don't copy in a step that writes machine state (`werkmeister registry sync`, `werkmeister infra proxy-reload`, `npm link`, global installs) as a run step: the run limits forbid it. Say it happens after merge instead, e.g. "the next `registry sync` after merge picks up the fragment edit". The CLI drops such steps from the distilled prompt and the autonomous brief too (SW-296).

## 5. Start each one with Remote Control on

`werkmeister workspace prompt --args --start <workspace dir>` prints the run's `title`, `model`, `prompt` and `background` as JSON: the same ones the pane's ▶ Start work sends, with the run limits (autonomous) or the interactive line already in `prompt`. An autonomous workspace's `BRIEF.md` carries the same limits from create. For an interactive one, write the decisions it must ask about to `<D>/.werkmeister/next-wave-decisions.txt` before it starts; the launcher appends them to its prompt.

Every run starts with Remote Control on, so the person can follow and answer it from claude.ai/code or the Claude app. Start every workspace through `start-rest.sh` beside this file, the one launcher (SW-1313): it starts them **one at a time**, in the order given, where this session runs, picked the way core's `claudeLauncher` picks: a VS Code integrated terminal (`vscode`, named `claude <W>`, with the model from the workspace's `.claude/settings.json`) when you run in one, else its own Terminal window (`terminal`, a `.command` file passing `--model`). `WERKMEISTER_LAUNCHER=vscode|terminal` forces either. Off macOS every session runs in a detached tmux session named after its workspace, and the script stops before the first start when tmux isn't installed (SW-1580). It keeps each prompt in a file in its scratch folder, so quotes and newlines stay intact.

First read `Sessions: <live> of <limit>` from `werkmeister budget status`: `--no-fits` skips the machine-wide session check, so the foreground call starts only as many as there is room for, two at most, and none when there is no room (SW-1485). With `(no limit)` there is always room; with a `--cap N` the person asked for, N is the limit. Start those in rank order, in the foreground, with `--no-fits` (no budget check) and a Bash timeout of 5 minutes: each start waits up to 60 s for its session. The script never starts a workspace that already has a live session (`werkmeister internal session-live "$D"` exits 0), with or without `--remote-control` (SW-1369): a call cut off by a timeout may already have opened its window, so rerun the script rather than opening a session by hand. Then start the rest, still in rank order, with **one** background command (SW-1220): it starts each once fewer of the wave's sessions run than the cap and `werkmeister budget fits "$D" --wait` says yes. The cap comes from `budget.sessions` in the machine config (4 when unset, SW-1485); pass `--cap N` only when the person asks for another cap for this run. That check holds the start while the machine's focus sessions, this wave's or not, are at the cap, prices the workspace's services as the scheduler does, waits while anyone is queued or the Mac's load is over `budget.host_load_mac`, and reserves the room it takes for 10 minutes, so a session that hasn't reached `feature up` yet still counts. A session uses no slot once every PR its workspace needs is open (not a draft) or merged: it only waits for review (SW-1651) or the release (SW-1623). A draft PR, one closed without merging or one still to open keeps the slot; so does a repo with no PR file while another PR is open (`werkmeister pr adopt --no-pr "<reason>" <repo>` says it needs none). Each poll checks again, so opening or merging a PR frees the slot without a restart, and the `waiting:` line says how many sessions it left out, open and merged.

```bash
"<this skill's dir>/start-rest.sh" --no-fits "$D1" "$D2"
"<this skill's dir>/start-rest.sh" "$D1" "$D2" -- "$D3" "$D4" "$D5"   # background; before --: already started, counted only
```

Report each `started <W>` line as it comes, with its `attach:` command when it has one. `needs a person <W>` means the session is open but hasn't begun, probably at Claude Code's trust prompt: tell the person where to answer it, and never answer it for them. When it prints `waiting: …` or `budget fits`'s `doesn't fit` lines, tell the person what it waits for; `skipped <W>` names a workspace that never fits the budget.

The script confirms each start with `werkmeister internal session-live "$D"` for up to 60 s and prints `not confirmed <W>` when none appears. Under heavy load a window can take a minute to open; a rerun skips it once it has. If a `vscode` session opens without `--remote-control`, the installed werkmeister extension predates `remote_control` (SW-499): tell the person to update it (`packages/werkmeister-vscode/README.md` § Install) and to type `/remote-control` in that session. Report each session's Remote Control name (`$W`).

When the person asks for Claude Desktop instead: `start_session` with `title`, `model`, `prompt` and `background` unchanged, `initiation: "user_asked"`, `cwd` = the workspace dir, `use_worktree: false`, `context: "fresh"`, one message each preceded by a bold title line, with a chapter marked first when starting two or more. It has no Remote Control option, so tell the person to type `/remote-control` in each session it opens.

Everything started carries the `focus` label (set at create, or `werkmeister workspace init --labels focus`), so `/check-in` cycles only this wave.

## Common mistakes

| Mistake | What happens | Do instead |
|---|---|---|
| Two tickets that edit the same module in one wave | Rebases and conflicts for every later PR | Split by file overlap (step 3) |
| Two tickets whose impact sets share a file started in parallel | Merge conflicts, or one PR invalidates the other | Sequence them (step 3, Impact overlap) |
| Creating workspaces before assigning the wave's tickets | The board can't show who runs the wave; someone assigns 30 tickets by hand afterwards | `werkmeister issue assign` first (step 3) |
| Creating workspaces in parallel | Worktree and slot races on the shared source repo | One `werkmeister workspace new` at a time |
| Every service on every workspace | Watchers and parallel installs saturate the host (load 155 with 5 runs) | Only what the ticket says to run; stop after `pr open` |
| Starting a ticket that waits on an unmerged or unreleased one | Wasted run, or a PR built on stale main | Classify it Blocked |
| Running headless (`claude-send`), or a launcher without Remote Control | Nothing to watch or answer from claude.ai/code or the app | `start-rest.sh` (step 5), which passes `--remote-control` |
| Putting the prompt inline in `osascript … do script` | Its quotes and newlines break the command; the window runs nothing | `start-rest.sh` (step 5), which writes a `.command` file |
| One background `budget fits --wait` per remaining workspace | They race: starts go out of rank order and past the cap | One `start-rest.sh` run for all of them (step 5) |
| Putting a `claude …` command in the VS Code URI | The extension builds the command from the URI's fields and never runs shell text from it | `prompt=` and `remote_control=1`, as in step 5 |

## Stop when

Every ticket in the wave has a workspace and a started session with Remote Control on, labelled `focus`, and the person has the wave table plus the deferred list. Follow-up questions from the runs come back through `/check-in`.
