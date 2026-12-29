---
name: postmortem
description: "Run the post-mortem that comes before `werkmeister workspace close` in a workspace (a folder with .werkmeister/workspace.yml above it): gather every problem in the run, agree with the person what changes so it doesn't recur, write postmortem.md and act on each change. Use when the user says 'close out', 'post-mortem', 'postmortem', 'retro' or 'what went wrong in this run', shipped or abandoned."
---

# postmortem — lessons before close-out

> Paths: `~/.werkmeister/` and a workspace's `.werkmeister/` are the current names. A machine or workspace set up before the rename moves its old directories with `werkmeister machine migrate`.

Lessons found mid-run are lost when the workspace is removed unless someone asks
for them on purpose. `werkmeister workspace close` refuses until `postmortem.md` exists at
the workspace root, unless the person says to skip it
(`--skip-postmortem "<reason>"`, MCP `skip_postmortem`). Never skip it on your own.

Do not rebuild the CLI or run `werkmeister registry sync` at close-out, even after the PR merged or shipped: that belongs to the root session at the start of the next wave.

1. **Gather.** List each problem with where you found it. Ask nothing yet.
   - **PRs:** each PR file's `url:` (ICM `stages/*/output/pr-*.md`, JIT
     `.werkmeister/notes/pr-*.md`) → `gh pr checks <url>` and
     `gh pr view <url> --json commits,reviews,comments`. Failed checks, Auto-fix
     commits, reviews or comments that asked for changes.
   - **Issues filed from the run:** issue bodies name the workspace, so
     JQL `text ~ "<workspace>"`, or
     `gh issue list -R jbbz-sandbox/werkmeister --search "<workspace>" --state all`.
   - **Deviations:** ICM `stages/*/output/` (deviations in `exercise.md`, FAIL
     rows); JIT `.werkmeister/notes/`.
   - **Review leftovers:** every `left:` row in each `review.md` the run wrote
     (ICM `stages/*/output/review.md`;
     `find stages .werkmeister -name review.md 2>/dev/null` finds the rest;
     never search the code worktrees, whose own `review.md` files are not this
     run's). List
     each with its file. They are not problems: step 4 triages them.
   - **Context:** run `werkmeister workspace context` with a 5 min timeout (close-out
     writes `context.md` only after `postmortem.md` exists). Propose a problem row
     for each session with a compaction or a peak over 80% of its window, naming
     the session, its peak % and what filled it. A peak % of `—` was not read:
     say so, never count it as under 80%.
   - **Gate failures and the person's corrections:** this session's transcript,
     and the workspace's other sessions through the werkmeister
     `claude-transcript` MCP tool when it is available.
   - One cause is one problem: a CI failure and the issue filed for it are one row.
2. **No problems and no `left:` rows:** write `postmortem.md` with
   `Problems: none`, commit it (step 7; `werkmeister workspace close` pushes it), say so, and go on. Ask nothing.
   With `left:` rows but no problems, skip step 3 and still run step 4.
3. **For each problem** first search the tracker:
   `werkmeister issue search '<key word> OR <key word> OR <file name>'`. It lists
   the project's open issues and, when the project sets `known_issues`, that
   Jira project's known issues, closed ones included; it says which known-issues
   project it searched, or that none is set. Then search the known-issues file
   of the folder that
   holds the workspace (`../KNOWN-ISSUES.md`) for the problem's key words and
   the file it touches: `grep -n -i -E '<key words>|<file name>' ../KNOWN-ISSUES.md`
   (no file: no match). A match describes the same problem, not only the same
   words. A matching row or known issue means it has happened before (below).
   Then show the problem, its source and its cause, and propose
   what could have been done differently plus the action that makes it stick
   (step 6). The person accepts, edits or rejects each. Batch them in one
   question where the asking tool allows. Ask even in an `autonomous` run:
   close-out is the person's step. Decide file or known issue by cost and
   recurrence, not by whether a workaround exists (SW-1399). File a tracker
   issue, and propose fixing it, only when the problem cost real time in this
   run (one extra gate run or more, a fixup, or a person's time) or has
   happened before (`werkmeister issue search` finds it, or a
   `../KNOWN-ISSUES.md` row names it: the ticket then links the first
   occurrence, quoting the row in its body, and that row is replaced with the
   new key). Also file when it
   could lose data or is a security gap. Anything else is
   one-off friction: a known-issue row (step 4), not a ticket.

   When a known issue in Jira comes back, file the ticket with
   `--relates <its key>` and quote it in the body, then close it:
   `werkmeister issue update <its key> --status Done --comment "Came back in <workspace>: filed as <new key>"`.
   Close every known issue that describes the problem. One that is already
   closed names its ticket in a comment (`werkmeister issue view <key>`): when
   that ticket is open, comment on it instead of filing.
4. **Triage each `left:` row,** one question per row, in order. Ask even in an
   `autonomous` run. Show the finding, its file and its `left:` reason, then offer
   these, recommending **file** only when the finding meets step 3's bar (run
   step 3's search for it first: a matching row or known issue meets it), else
   **known issue**:
   - **file:** a tracker issue through the workspace's `issues-report.md`
     (search first, as it says). The body names the workspace and the PR URL
     (the PR file's `url:`); relate it to the workspace's issue where the filing
     command allows it. Cite the run's own files (`stages/*/output/*`, scripts
     it wrote) by the workspace's record branch on the workspace repo plus the
     path, or a permalink at the pushed commit, never by the workspace folder:
     close-out removes the folder before the issue is worked.
   - **known issue:** with a known-issues project (step 3's search names it),
     one issue per finding: `werkmeister issue create --project <known-issues key>
     --type task --title "<the finding>" --body-file <file>`, the body holding
     what happened, where it came from (the workspace, the file and the PR URL)
     and the proposed fix. Add no row to `../KNOWN-ISSUES.md`. With none set, a
     row in the known-issues file of the folder that holds
     the workspace (`../KNOWN-ISSUES.md`, created if missing): the finding,
     where it came from, and its proposed fix. Either way, only after step 3's
     search found no match; a match is filed instead.
   - **drop:** with the person's reason.

   Do each choice as it is made and record it in the leftovers table (step 5).
5. **Write `postmortem.md`** at the workspace root:

   ```markdown
   # Post-mortem — <workspace>

   Date: YYYY-MM-DD
   Issue: <issue ref or none>

   | # | Problem | Source | Cause | Agreed change | Action |
   |---|---|---|---|---|---|
   | 1 | <what went wrong> | <PR #440 CI `test`, transcript, exercise.md, SW-107 …> | <why> | <what changes> | <link or path, or `rejected: <why>`> |

   ## Review leftovers

   | # | Finding | From | Decision | Link or reason |
   |---|---|---|---|---|
   | 1 | <the left: row> | <stages/03_implement/output/review.md> | file / known issue / drop | <issue or known-issue URL, `../KNOWN-ISSUES.md`, or why dropped> |
   ```

   With no `left:` rows, write `Review leftovers: none` in place of that table.

6. **Do each accepted action** and put its link or path in Action. Rank them:
   pick the highest one that makes the lesson reach every installation of werkmeister.
   1. **Shipped change, through an SW issue** (bug, feature or task): a code,
      skill or generated-text change. A `_shared/` or other generated file belongs
      here too: the workspace's copy is regenerated, and removed at close-out. Use
      the workspace's `issues-report.md`; `werkmeister issue create --project SW …`.
      When the lesson names one repo's files, scripts or commands, the ticket
      targets that repo's `.werkmeister/services.yaml` `test:`/`validate:` text
      or its archetype (SW-143, SW-190), not the generic ICM templates: check
      this before filing a change to generated contract text. When both are
      needed, file the generic rule in neutral words and put the repo's names
      in its services.yaml (SW-1410).
      Before filing, run `werkmeister issue search <the change's key words and the
      file it touches>`. When an open ticket already asks for the same change, add
      this run's evidence to it (`werkmeister issue update <KEY> --comment …`) and
      put that key in Action, instead of filing a parallel ticket. When it covers
      only part, file with `--relates <KEY>` and say in the body what the new one
      adds (SW-1312).
      Type the filing by what happened, not by what the fix proposes:
      something that behaves wrong today (a command fails, a contract misleads,
      a check misses) is a bug, even when the fix reads as "make X do Y"; a
      feature is new behaviour nothing promised before. A proposed new contract
      rule names the failure it prevents and the run where it happened (record
      branch and file); when it would only restate an existing rule, the ticket
      sharpens that rule instead of adding one (SW-1399). Where a proposed new
      rule goes is set by `docs/code-style-guide.md` § Standard, skill,
      contract or check? in the werkmeister repo.
   2. **Standards edit:** a property the code must have. Check
      `docs/code-style-guide.md` § Standard, skill, contract or check? in the
      werkmeister repo first: a procedure is a skill and a mechanical rule is a
      check, and both are filed through rank 1. Never edit the standards
      checkout itself: `werkmeister standards edit` prints the folder to edit, a
      worktree of its repo in this workspace. Run `werkmeister standards check
      --tree <folder>`, show the person the edit (`git -C <folder> diff`), then
      `werkmeister standards pr --title "<title>" --body "<why>"` with a 5 min
      timeout. It opens the PR, removes the worktree and prints the URL for the
      action row; if it fails, rerun it. Close-out refuses while an edit is not
      published. When `standards edit` says there is no repo to open a PR on,
      edit the folder it names in place.
   3. **Memory entry, only for one person's own preferences,** such as their PR
      rules. It lives in Claude Code's auto-memory on one machine
      (`~/.claude/projects/<project>/memory/`), in no repo, and never ships with
      werkmeister: another developer's Claude, or yours on another machine, never
      sees it. Never use it for a lesson about how werkmeister works. Never a
      note inside the workspace: it is removed at close-out.

   **Known issue** (an issue in the known-issues project, else a row in
   `../KNOWN-ISSUES.md`, as in step 4, after step 3's search found no match) is the action
   for one-off friction that misses step 3's bar, in place of the ranks above;
   a real cost or a recurrence is filed and fixed through rank 1.

   **Already enforced by `<check>`** (for example `name:check`) is also an action
   when a shipped check already catches the problem: confirm it does, name the
   check in Action, and file nothing.
7. **Commit `postmortem.md`** on the workspace (record) branch; `werkmeister workspace close` pushes it. Then
   close out as `workspace-pr` step 6 says: ask the person before
   `werkmeister workspace close`.
