---
name: triage
description: Use when asked to triage, groom, prioritize, reorder or "check" a project's Jira or GitHub backlog or board (a project under projects: in ~/.werkmeister/config.yaml), when new issues need placing, when the weekly backlog report or notification comes up, or on "/triage".
---

# triage

The board order is the priority, and the priority field is only a rough tier (High / Medium / Low). Triage places new issues and repairs the order. **You propose, the person approves, then you apply.** `/next-wave` reads this order, so triage before a wave when the report shows new issues.

On GitHub the board is the project's Projects (v2) board and its item order is the rank. The priority tier and the work-in-progress status are labels on the issue: `priority:high` / `priority:medium` / `priority:low` (none counts as Medium) and the `status: in progress` / `status: in review` labels werkmeister's status moves write. Blockers are GitHub's "blocked by" relationships; an issue with sub-issues counts as an epic.

**Project rules.** The project's own instructions (the CLAUDE.md files in your context) can add placement rules, links to add, report flags and a group cap. Read them before step 1 and apply them on top of the rules below; with none, the rules below are the whole set. Keep priorities matching position either way, because `/next-wave` sorts by priority before rank.

Scripts sit next to this file: `S="${CLAUDE_PLUGIN_ROOT}/skills/triage"`.

**Fewer turns.** Each step below is one turn: send its independent calls together (several Bash and MCP calls in one message, or one Bash call that chains them), and never fetch one ticket at a time. Triage needs about five turns before the proposal: read, map, propose, then apply and verify.

## Steps

0. **Project.** Pick the project as `werkmeister issue ready` does: the one the person names, else the workspace's (`project:` in its workspace.yml), else the `default: true` one under `projects:`, else the only one (`werkmeister project list --json` prints them, the organization's shared ones included). No `board:`: say triage needs `board: { id, ready }` on the project and stop. No `projects:` at all: say so and point at `werkmeister project add`.
   - Jira: `KEY` = `tracker.project`, `ARGS="--project $KEY --board <board.id>"`. Credentials: `eval "$(werkmeister project env <project name>)"` in the same shell before any script; it exports `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN` for that project's site, and the scripts read only those. A project with no key: say triage needs one and stop.
   - GitHub: `ARGS="--tracker github --owner <tracker.org> --board <board.id> --project <project name> --components <repo.components names, comma-joined>"`, and `RANK="--tracker github --owner <tracker.org> --board <board.id>"`. Reading the board needs the `read:project` token scope and moving items needs `project`: if `gh auth status` lacks them, ask the person to run `gh auth refresh -s project` in their own terminal (it opens a browser). `--epic-steps` is Jira only: GitHub has no "relates to" links. Give it the step epic's key (`--epic-steps KEY-179`); bare, every epic's children count as steps, and a group's "relates to" link from a member under some other epic then reads as an order problem.
   - Machines (SW-1577): `next_wave.machines` in `werkmeister machine config`'s output maps each machine that runs waves to what it takes. Not there: skip every line about machines below.
1. **Report**, in one message with its independent reads:
   - `python3 -I $S/report.py $ARGS --details --out ~/.werkmeister/triage/reports/$(date +%F).md`, plus any flags the project's instructions add. It reads Jira and writes only the last-triage mark (step 6); its first run carries a local mark (`~/.werkmeister/triage/<KEY>-last-triage`, or the older `~/.cache/backlog-triage`) over to the Jira project property once. `--details` adds the whole board order with each ticket's links, the open groups (the newest `Grouped PR` comment on each lead, with members that have closed since flagged), and every new ticket in full, so step 2 needs no per-ticket fetches. The saved file has all of it when the output is cut short.
   - `werkmeister workspace list`; the repo's `.werkmeister/services.yaml` `repo.components` (§ Components); `gh pr list -R <owner/repo> --state merged --limit 50` for step 3's shipped-member check; `git -C <repo checkout> fetch origin main` (a `cannot lock ref` error means a workspace is fetching at the same moment: rerun it); and `KNOWN-ISSUES.md` in the workspaces root (`paths.workspaces_root`, which `werkmeister machine config` prints) for step 3's known-issues pass, plus `werkmeister issue ready --project <known-issues key>` when the project has one (`knownIssues` in `project list --json`). Neither: skip the pass and say so.
2. **Read the new issues** in full from the report's "New tickets in full": description, links, and whether a workspace is already on it (the workspace list from step 1). A new Jira ticket may arrive with a component, a rank and a group already: `issue create` sets them (SW-1588). Check them against step 3 and propose only what is wrong; don't redo the rest.

   **Map to code**, for each ticket in the report's "Code named in new tickets" section (a ticket with nothing named skips this). Steps 2.2–2.5 compare with the main step 1 fetched. Send every ticket's `graphify_find` calls in one message, then every `graphify_impact` and `graphify_tests_for` call in the next, and run 2.4 and 2.5 for all tickets as one Bash call.
   1. Files → component: drop a trailing `:<line>`, then take the longest `paths` prefix in § Components that covers each named file (`file` is the prefix or starts with `prefix/`). No match: judge from the description, as for any ticket.
   2. Symbols (named spans that are neither a path nor a werkmeister command), only when the Graphify MCP is connected: `graphify_find` with `repository_id` = the repo's `owner/name` (`git remote get-url origin`). With several definitions, never take one in a test file (a co-named test helper, such as `runGate` in `test/gate.test.mjs`); take the one in a file the ticket names, else list the candidates. Then `graphify_impact` for the caller files and `graphify_tests_for` (on the definition's id) for the tests. The tests are the ones that import or call it: its linked `tests` (`call_direct`, `call_via_one_caller`) and its `weak` hits with `rule: reference_edge` (an import). Drop `weak` hits with `rule: name_stem`: a test that shares a name is not a link (SW-1390: `gate.test.mjs` was listed for the PR gate's `runGate`, which it never imports). An empty answer is not proof of none: the graph can miss imports across packages (`seedDashboardHome` showed 0 callers but has one in `apps/cli` and two tests), so on an empty callers answer use `git -C <repo checkout> grep -n <symbol> origin/main` instead and say so. When no test is left, list the test files that import the definition's module, `git -C <repo checkout> grep -l "<module basename>" origin/main -- <the repo's test paths>` (the file name without its extension, so it matches any language's import; for `runGate` in `pr_lifecycle.ts`: `"pr_lifecycle"`), never a grep for the symbol's name, and say so; more than 10, the first 10 and `+<n> more`. Only when the ticket names no file, map the definition's file through step 1: a symbol can live in another component's file (`buildAllowRules`, a permissions symbol, sits under `src/harness`).
   3. Graph age: each Graphify answer carries `commitSha`. When it differs from `git rev-parse origin/main` in the repo checkout, the proposal says `graph as of <sha>, main at <sha>`.
   4. Main may already fix it (SW-913): `git -C <repo checkout> log --oneline origin/main --since=<ticket created> -- <files from step 2.1, without :<line>>`, plus `-S<symbol>` for each symbol. List any commits it prints beside the ticket.
   5. Running workspaces: `git -C <repo checkout> worktree list --porcelain`; for each other workspace's worktree, its files are `git -C <wt> diff --name-only origin/main...HEAD` plus those in `git --no-optional-locks -C <wt> status --porcelain` (without that flag `status` rewrites the worktree's index and can collide with its agent's commit; a workspace with no commits yet has only the second). A ticket whose files are in a workspace's set overlaps that workspace.
   6. Same code: tickets that resolve to the same symbol, or name the same file or the same command span (`pr open`), either change the same function (they must share a group) or are likely duplicates. Judge which from the descriptions.
3. **Propose** one table: key, summary, proposed priority, and position (the whole open order, top to bottom). List separately the links to add, the priority changes, and likely duplicates. Order by these rules:
   1. Work in progress first: In Review, then In Progress. Finish before starting.
   2. Then To Do, by value: bugs that break daily work or CI, then the current theme, then everything else.
   3. Every blocker sits above what it blocks.
   4. Any placement rule the project's instructions add (for example, a step ranked just above the tickets it should close).
   5. Work the person has parked or isn't doing goes at the bottom as Low. Priority never rises down the order: a Low card above Medium ones is either parked (move it down) or mis-tiered (raise it).
   6. Epics go last. They aren't cards.

   Also list likely duplicates by topic, not title (e.g. two tickets asking the gate to run `biome ci`), plus the same-code pairs from step 2, and the links the project's instructions ask for.

   Under the order table, a **Code map** for the tickets step 2 mapped: `Key | Files | Component (paths / judged) | Same code as | Workspace overlap | Main changed since | Tests`, with the graph age line when it applies.

   Then propose **groups**: one workspace and one PR for tickets that would otherwise each pay for their own stages and gate run. `/next-wave` only reads groups, so they are made here. Show them as `lead ← members` with the shared file or text, under the order table.
   - Give every open ticket one component from § Components (a Jira component; on GitHub, a label). The report's "No component" section lists the ones without. List the assignments beside the order table.
   - Group by component and work type (SW-1422): tickets with the same component and the same work type (Bug → bugfix; Task and Story → feature, as `/next-wave` maps them: a group runs under its lead's stages) form one group of up to 15 tickets, unless the project's instructions set another cap. Code-logic bugs included. Leave out big stories, tickets for another repo, and tickets that overlap a running workspace (the Code map's Workspace overlap; they wait for the next group). Split a larger set by rank. Tickets of one work type that change the same function (the Code map's Same code as) always share a group; a Bug and a Task that do go in their two groups, and `/next-wave` sequences them (its impact overlap).
   - The lead is the group's highest-ranked ticket; the group runs at the lead's rank, so members keep their own rank.
   - Never group a big story, a blocked ticket, a ticket that leaves a design choice to the person, or a ticket the project's instructions keep alone, with anything else.
   - A ticket that renames or moves code across 10 or more files goes in a group of its own, or last in its group: its commit overlaps the other tickets' lines and fails the gate's revert-alone row (SW-1337).
   - Extend an open group (its lead has a `Grouped PR (triage …)` comment) instead of starting a second one for the same component and work type: one component may have two open groups, one per work type. A member whose lead is in flight (has a workspace) waits for the next group.
   - The report's "Open groups" lists each group's current members and flags the ones that closed: leave those out of the new member list. Check the rest against step 1's merged PR titles: a member that shipped gets closed, not left in the group. It also flags a group whose open members' work types differ from the lead's (`mixed work types`, one made before SW-1422): propose splitting it into one group per work type.

   Then the **machines**, only with `next_wave.machines` (step 0): a `Machine` column in the order table for each group's lead and each To Do ticket in no group, leaving out epics and parked work. `/next-wave` starts a ticket only on the machine its `wave-<name>` label names.
   - A whole group goes to one machine: the label sits on its lead, never on a member.
   - Follow what each machine's description says it takes. When several fit, balance the load.
   - Groups and tickets that change the same files go to the same machine: `/next-wave` can't see another machine's workspaces (SW-1106), so it can't sequence them.
   - Keep a label that still fits (the report's `Machine` column). Propose only the changes.

   Then the **wave plan**, also only with `next_wave.machines`: what each machine starts in the next wave, in order, and what waits. It is one plan for all machines, because no machine's `/next-wave` sees another's workspaces (SW-1106). Pick it by the `werkmeister:next-wave` skill's step 2, and step 3's **Groups first**, overlap and **Impact overlap** rules, run over every machine's candidates together: two tickets that overlap never start together, on one machine or on two. Assign nothing and create nothing: each machine's `/next-wave` does that. Compare the candidates with every In Progress and In Review ticket in the report too, whichever machine holds it, by its `Touches:` comment or the files and functions it names: a candidate that overlaps one goes under `Waits`. Show it in the plan file's form:

   ```markdown
   # Wave plan YYYY-MM-DD

   ## Start on <machine>

   | # | Lead | Members | Mode |

   ## Waits

   | Ticket | Machine | Waits for | Why |
   ```

   One `Start on` section per machine. `Waits for` names the ticket that must merge first, or the event. An overlap the person allows for this wave gets a line under the title, naming both tickets.

   Then the **known-issues pass**, over the rows of the workspaces root's `KNOWN-ISSUES.md` and the known-issues project's open issues (step 1): problems post-mortems kept out of the tracker on purpose. Read a known issue in full (`werkmeister issue view <key>`) only when you propose to file or delete it. One table, `Row or key | Proposal | Why`, each one of:
   - **delete:** a Done ticket or a shipped release already fixed it. Name that ticket or release (the report, step 1's merged PRs, or `git log origin/main` on the file the row names).
   - **file:** it has come up again (a later row, a run-filed ticket or a post-mortem names the same problem), or it now meets the filing bar: it cost real time (one extra gate run or more, a fixup, or a person's time), could lose data, or is a security gap (SW-1399, the post-mortem's step 3). Give its type and title. Run `werkmeister issue search <its key words>` first: an open match in the project takes this row's evidence as a comment, not a new ticket. When the row proposes a rule, place it by `docs/code-style-guide.md` § Standard, skill, contract or check? in the werkmeister repo.
   - **keep:** the rest. Give only their count.
4. **Wait for approval.** It's a bulk edit: the order, the groups, the machines, the wave plan and the known-issues pass are approved together. A known-issues row or issue the person rejects stays as it is.
5. **Apply.** On Jira, write the approved proposal as one plan file and run `python3 -I $S/apply.py <plan.json>` (its docstring has the format; `--dry-run` prints the writes first). It sends priorities, components, machine labels, links, group comments, the members' "relates to" links and closes in parallel, drops group members that have closed, skips links that already exist, and then runs `rank.py` with the plan's `order`. A group's entry is the lead's full member list, from the report's "Open groups" plus the new members. Chain step 6 onto it: `python3 -I $S/apply.py plan.json && python3 -I $S/report.py $ARGS --verify`. These are the calls it makes, through the `jira` skill when one has to be made by hand:
   - priorities with `PUT /rest/api/3/issue/KEY`
   - links (direction in the `jira` skill)
   - components: `PUT /rest/api/3/issue/KEY` with `{"fields":{"components":[{"name":"<component>"}]}}`. A configured component the tracker doesn't have yet is made first: `POST /rest/api/3/component` with `{"project":"<KEY>","name":"<component>","description":"<what it covers>"}`.
   - machines: the plan's `machines` (`{"<KEY>": "<machine>"}`), sent as `PUT /rest/api/3/issue/KEY` with `{"update":{"labels":[{"add":"wave-<machine>"},{"remove":"<its other wave-* label>"}]}}`. Never `set`: it drops the ticket's other labels. An open member of a group whose lead has a machine loses its own `wave-*` label (`apply.py` does it from the plan's `groups`), or that machine would start it alone.
   - groups: on each lead, a comment `Grouped PR (triage YYYY-MM-DD): <lead> leads one workspace and one PR for <members>. One commit per ticket so each can be reverted alone. Close each member when the PR ships.` (members as inline cards), and a "relates to" link from each member to the lead. When a group is extended, post a new comment with the full member list; the newest comment wins.
   - code map: on each new ticket in the approved proposal that got a Graphify answer in step 2, one comment `Touches: <files>; <n> callers; tests: <test files that import or call it, step 2.2>; graph commit <sha>`, ending ` (main at <sha>)` when the two differ. On GitHub, `gh issue comment N -R <owner/repo> --body "Touches: …"`. No Graphify answer, no comment. `/next-wave` and the workspace's research stage start from it.
   - then the order: `python3 -I $S/rank.py KEY KEY ...` with the full order. It ranks one at a time and checks itself.

   On GitHub (`gh`, each issue as `N -R <owner/repo>`), all the edits and comments in one Bash call, then `rank.py` and the step 6 report chained after them:
   - priorities: `gh issue edit N -R <owner/repo> --remove-label priority:<old> --add-label priority:<tier>`. Create a missing `priority:` label first, as for components.
   - blockers: `gh api graphql -f query='mutation($i:ID!,$b:ID!){addBlockedBy(input:{issueId:$i,blockingIssueId:$b}){issue{number}}}' -f i=<blocked id> -f b=<blocker id>`, the ids from `gh issue view N -R <owner/repo> --json id`.
   - components: `gh issue edit N -R <owner/repo> --add-label <component>`. A component the repo has no label for yet is made first: `gh label create <component> -R <owner/repo> --description "<what it covers>"`.
   - machines: `gh issue edit N -R <owner/repo> --add-label wave-<machine>`, plus `--remove-label <label>` for another `wave-*` label the issue has. When a group's lead has a machine, remove the `wave-*` label from each open member too. A label the repo doesn't have yet is made first, as for components.
   - groups: on each lead, `gh issue comment N -R <owner/repo> --body "Grouped PR (triage YYYY-MM-DD): …"` with the same text as above and members as `owner/repo#n`. GitHub has no "relates to" link; the comment's mentions link each member to the lead.
   - then the order: `python3 -I $S/rank.py $RANK <owner/repo#n> ...` with the full order. It moves one board item at a time and re-reads the board to check.

   The known-issues pass, on either tracker, after the order: for each approved **file**, `werkmeister issue create --project <KEY> --type <type> --title "<title>" --body-file <file>` (Jira) or `gh issue create -R <owner/repo>` (GitHub), the body quoting the row; an open match gets `werkmeister issue update <KEY> --comment …` (GitHub: `gh issue comment`) instead. Then replace the row with the key. For each approved **delete**, remove the row. A known issue in Jira is closed instead: for **file**, create the ticket with `--relates <its key>`, then `werkmeister issue update <its key> --status Done --comment "Filed as <new key>"`, with the open match's key when the evidence went there; for **delete**, `--status Done --comment "<the ticket or release that fixed it>"`. Edit only the rows the person approved. Step 6 then lists the new tickets as new: place them as it says.

   The wave plan, on either tracker, after the order: write it to `next-wave-plan.md` in the workspaces root. Rename an existing one to `next-wave-plan-<its date>.md` first. Copy the same file to each other machine's workspaces root when the project's instructions say how to reach it; otherwise give the person the file's path and ask them to copy it. Say which machines have it.
6. **Verify** with `python3 -I $S/report.py $ARGS --verify`, chained after step 5. It exits 1 when "Order problems" or "not linked" isn't empty; otherwise it records the last-triage mark, so next time only issues created after now count as new, on every machine: on Jira the mark is the project property `werkmeister.triage` (SW-1409). Setting a project property needs Administer Projects: when Jira refuses the write, it warns and keeps the mark in the local file, and the later of the two marks counts. "Order problems" covers rules 1 and 3–6 (`--self-test` checks those rules offline). A rank call can return 204 without moving the card, so trust the report, not the status code. A ticket the report lists as new that the proposal didn't place was filed during the triage: propose its placement before you mark. `--mark` alone (`python3 -I $S/report.py --project $KEY --mark`; GitHub: `--project <project name>`) records the mark without checking.

## Components

One per ticket: the subsystem its fix lands in. With the work type, they are the grouping key (step 3).

The list is the project's own, not this skill's: `repo.components` in the repo's `.werkmeister/services.yaml` (the repo the project's tickets land in), a map of component name to what it covers. `werkmeister registry sync` copies it to `repos.<repo>.components` in `~/.werkmeister/services.yaml`. Read the repo's file, so a list merged today is used today. A component can be `{ description, paths }` instead of a plain description: `paths` are repo-relative prefixes, a directory or a file, and the longest one covering a named file picks its component (step 2).

- No `repo.components`: propose a list with the order table (about a dozen, from the open tickets' subsystems) and stop. Group nothing until the person has merged it into the repo.
- A set of tickets fits none: propose the new component with the order table. It is a change to that file, through a PR, never a name made up in the tracker.

## Limits of the code map

- Graphify is optional. With no Graphify MCP connected, skip steps 2.2 and 2.3; the rest of the code map needs only the repo's files and git, and covers the files a ticket names. You get no symbol resolution, callers, tests or `Touches` comment, and nothing else in triage changes.
- Only `main` is indexed, not workspace branches. Overlap with a workspace comes from its worktree's diff and status (step 2.5), never from the graph.
- A graph answer describes the code at its `commitSha`. Say so when that is not `origin/main`.
- Tickets that name no code (project and manual tickets) skip the code map.
- Only this machine's worktrees are seen, not other people's workspaces (SW-1106).

## What the report flags

| Section | Usual fix |
|---|---|
| New since last triage | Place it (step 3) |
| Run-filed tickets per week (Jira) | Nothing to fix: tickets runs and post-mortems filed (their body's `Workspace:` field) beside all created, last 6 weeks; the count SW-1399's filing bar should bring down |
| No component | Assign one from § Components (step 3) |
| Order problems | Move the blocker up or the blocked item down; work in progress to the top; with `--epic-steps`, a step's "relates to" ticket to just below that step; a Low card above higher ones down (parked) or its priority up; epics to the end |
| Dependency written but not linked | Add a "blocks" link, on GitHub a "blocked by" relationship (the description's "Depends on" was never linked) |
| In Review for over 7 days | Ask the person: merge, nudge or drop |
| To Do with no update for 30+ days | Ask the person: keep (and re-place), or close |
| Open groups: `mixed work types` (`--details`) | Split the group by work type (step 3) |

## Schedule

A per-machine option; the plugin installs nothing. A launchd agent (or cron) can run `report.py --notify` weekly. It only reads and doesn't start Claude; the person runs this skill to act on it. Point it at the plugin copy, not a hand copy of this skill (a copy falls behind the plugin), with the project's flags, e.g. `ProgramArguments`: `/bin/zsh -c 'python3 -I <checkout>/plugins/werkmeister/skills/triage/report.py --project SW --board 1 --epic-steps SW-179 --notify --out ~/.werkmeister/triage/reports/$(date +%F).md >/dev/null'`, `StartCalendarInterval` Monday 09:00, `StandardErrorPath` `~/.werkmeister/triage/reports/launchd.log`, where `<checkout>` is the werkmeister checkout: the folder two levels above `paths.werkmeister_root` (its `apps/cli`) in `~/.werkmeister/config.yaml`. On Jira the last-triage mark is the project property `werkmeister.triage` (`{"last_triage": "<ISO time>"}`), shared by every machine and every copy of `report.py`; a local mark (`~/.werkmeister/triage/<KEY>-last-triage`, beside `WERKMEISTER_CONFIG_FILE` when that is set, or the old `~/.cache/backlog-triage/<KEY>-last-triage`) is carried over to it on the next run. A GitHub project, or a Jira user the property write is refused to, keeps the local file.
