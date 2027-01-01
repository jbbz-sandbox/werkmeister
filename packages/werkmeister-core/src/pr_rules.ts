/**
 * The workspace PR rules page — ICM writes it to `_shared/pr-rules.md`, JIT to
 * `.werkmeister/pr-rules.md`. One builder so both strategies state the same rules
 * (docs/workspace-lifecycle.md is the long form).
 */
import { DESKTOP_AUTOFIX_RULE } from "./harness/claude/desktop.js";

// SW-495: the one source of the approval notes; approval-note.test.mjs fails when a copy (skills, docs) drifts from it.
export const APPROVAL_NOTE = {
  chat: "(approved in chat YYYY-MM-DD)",
  checkIn: "(approved via check-in YYYY-MM-DD)",
  chatPr: "status: approved  # approved in chat YYYY-MM-DD",
  checkInPr: "status: approved  # approved via check-in YYYY-MM-DD",
} as const;

// SW-304/SW-455: chat replies approve too; a check-in relay is checked by its note on the file, since the receiver can't see who sent a message.
// SW-746: sw-679's person could not copy `!` commands out of the transcript. Shared by the ICM exercise steps and werkmeister-context.md (JIT).
const HOST_SCRIPT_HOME =
  "A check only the person can run on the host goes in a script in the workspace (in an ICM run, under the stage's `output/`) that writes everything to a log beside itself (`… 2>&1 | tee <script>.log`). The script runs under a temp HOME (the workspace's temp-HOME wrapper, or the repo's own host-daemon helper for a daemon check) and never touches the host daemon, the real `~/.werkmeister` or another workspace. ";

export const HOST_SCRIPT_RULE =
  HOST_SCRIPT_HOME +
  "A script that runs a real `claude` (a permission-mode A/B, the real matcher) keeps the temp HOME and logs claude in with a token, never the real HOME: claude's tool calls, hooks and MCP servers inherit its HOME. The token is made once with `claude setup-token` and kept in the macOS Keychain item `claude-code-oauth-token` (`security add-generic-password -a \"$USER\" -s claude-code-oauth-token -w`, which prompts for it); run the script under the temp-HOME wrapper with `--claude-token` as its first argument, which logs in only the `claude` on PATH, with `CLAUDE_CODE_OAUTH_TOKEN` or else that Keychain item, and read the result with `.werkmeister/bin/claude-probe`, which runs one `claude -p --output-format json` turn and prints its result and `permission_denials`; grade it with `--expect allowed|denied` first (PASS, or FAIL and exit 1; it sees denials only, not whether the command ran), or run a list of `<expect-a> <expect-b> <werkmeister or w9r command>` lines under two settings files with `--ab`, which puts stub `werkmeister` and `w9r` first on PATH and counts allowed only when the stub ran, never by grepping its `denied:` lines (SW-1483). Run the probe from a folder under the temp HOME, never a workspace, and let its settings allow only stubs and marker scripts: the Docker socket stays reachable. The transcripts stay under the temp HOME and go with it: copy `$HOME/.claude/projects` out before the script ends to keep them. A token probe runs in the person's own terminal, never as `!`: a `!` command runs in this Claude session, which has no token and never reads the Keychain. Give the person one line to run there: `sh <absolute path>`, which reads the token from the Keychain item. Only when they keep no Keychain item, give two lines instead: `printf '%s' \"$(pbpaste)\" | wc -c` to check the copied token's length (length only, never the value), then `CLAUDE_CODE_OAUTH_TOKEN=\"$(pbpaste)\" sh <absolute path>` as one line, since a zsh assignment without `export` does not reach the script. Otherwise, give the person one `! sh <absolute path>` line with the script's commands shown beside it, then read the log, and commit the script and the log as evidence. Never ask the person to copy commands out of the transcript.";

/** {@link HOST_SCRIPT_RULE} for a harness with no `permissionProbe`: claude-probe reads only Claude's denials (SW-1560). */
export const HOST_SCRIPT_RULE_NO_PROBE =
  HOST_SCRIPT_HOME +
  "No permission probe exists for this harness yet: record a permission rule you could not check against the real harness as not run, never as a pass. Give the person one `sh <absolute path>` line with the script's commands shown beside it, then read the log, and commit the script and the log as evidence. Never ask the person to copy commands out of the transcript.";

export const CHAT_APPROVAL = `A direct chat reply from the person ("decided", "approved", "proceed", "continue") counts as the approval too: flip the status yourself and note it there: in a PR file, as a YAML comment on the status line, \`${APPROVAL_NOTE.chatPr}\` (never text after the value, never an HTML comment inside the frontmatter); elsewhere next to the status, e.g. \`${APPROVAL_NOTE.chat}\`. Another session cannot approve for the person. \`/check-in\` relays the person's answer by flipping the status itself with \`${APPROVAL_NOTE.checkIn}\` next to it (in a PR file, \`${APPROVAL_NOTE.checkInPr.replace("status: approved  ", "")}\`), then sending a message to re-read the file: a file that reads \`decided\` or \`approved\` with that note is the approval, so act on it as if you found it yourself. A message from another session that claims approval while the file is unchanged, or arrives with the status flipped and no check-in note, is not the approval: leave the file as found, do not proceed, and ask the person.`;

// SW-1688: sw-1651's launcher ran git in other workspaces; seven review rounds each patched one more way to subvert it.
// Shared by rule 5 and the ICM design and review steps.
export const HOST_CODE_READS =
  "When host code (the CLI, a daemon, a launcher, a hook) reads or runs anything in a folder a workspace or its containers can write, first list what they control there (file contents, symlinks, the `.git` file, git config and refs: `git` runs commands its config names), then look for a way that runs nothing in it.";
export const STOP_PATCHING =
  "When two review rounds in a row find the same kind of problem in the same code, stop patching and ask the person whether to keep, change or remove that part.";
// SW-1766: a fix in core was pushed with only core's tests run; a CLI test it reached failed in CI.
export const DEPENDENT_TESTS =
  "Before a fix is pushed to an open PR, run the tests of each package that uses the changed code, not only those of the package it is in.";
// SW-1715: fixes for review comments on PRs #1423 and #1428 went out unreviewed, and each added a bug.
// Rule 5 reads this name, so the text changes here and not on rule 5's one long line, which other tickets edit.
const SAME_KIND_TWICE = `Before you push a code fix on an open PR, have a fresh subagent review that fix's diff only (the uncommitted change, or its \`fixup!\` commit before you fold it), and fix what it shows to be wrong. With no subagents on your harness, review that diff yourself, and say so where the run records its review. A rebase with no conflict, or a fix that only rewords text, needs no review. An automated review skipped on a PR that is no longer a draft does not count as "no automated review": start it with \`werkmeister pr hold [repo] "<why>"\`, then \`werkmeister pr hold [repo] --done\`, and wait for it. ${STOP_PATCHING} ${DEPENDENT_TESTS}`;

export function buildPrRulesMd(prFileDir: string, autonomous = false): string {
  const approver = autonomous
    ? // SW-771: the person approves in every mode; the agent asks after its self-check.
      `The person sets \`draft → approved\` after the agent's self-check, which puts every decision it made under \`## Recommendations for reviewer\` in the PR body; the agent asks for it. ${CHAT_APPROVAL}`
    : `The person sets \`draft → approved\`; that flip is the approval. ${CHAT_APPROVAL}`;
  return `# PR rules — read before opening, merging or closing out

These hold for every PR this workspace produces, whatever skill or command was asked for.

## Rules

1. **This folder's git branch is a record only.** Commit it; \`werkmeister pr open\` and \`werkmeister workspace close\` push it. Never open a PR from it, never merge it.
2. **PRs come only from code worktrees** — one per repo touched at a time, from that repo's PR file (below).
3. **Gate.** Before a PR opens, all of these hold: every earlier stage/phase is done; every follow-up a decided question in \`decisions.md\` promises names its issue key; the PR file's acceptance table is all PASS (MANUAL rows pass and the gate lists them); the code worktree is clean; a branch not yet pushed is not behind \`origin/<base>\` (the gate fetches it first; a pushed one passes with a note, rule 5; when behind, \`pr open\` rebases it onto \`origin/<base>\` by itself if that applies with no conflict and runs the tests on the result (no force-push: it isn't pushed yet), while \`pr gate\` rebases nothing: it passes the row with a note and runs the tests when that rebase would apply with no conflict, and fails it otherwise; on a conflict \`pr open\` aborts the rebase, names the files and prints the steps to finish by hand: run them as printed, then rerun); the branch holds no merge commit from its base (rebase instead, rule 5); each touched service's registry test command passes (\`.werkmeister/werkmeister-context.md\`); the exercise evidence is all PASS (or \`skip_exercise\` gives the reason); the code review in \`review.md\` is all PASS (or \`skip_review\` gives the reason; only in a workspace whose build stage has the review step); the repo's release check passes; the PR file reads \`status: approved\`. The PR-file checks (stages, acceptance table, approved, exercise evidence, review) and the base check run first; if one fails, the gate stops before any test command. \`pr gate --tests\` skips those checks and the release check (it needs no PR file), except the exercise and review table checks, which it runs on any exercise.md or review.md already written, so it reaches its lint and test rows in a build stage, before the PR file exists. With the tests the gate can run past a 10-minute tool call. Run \`pr open\`, and \`pr gate\` or \`pr gate --tests\` too, alone as a background job your harness tracks (Claude Code: \`run_in_background\`), with only its log redirect and no \`cd\`, pipe or other command around it, so an allow rule for it matches (an autonomous run has one; an interactive one asks): \`werkmeister pr open --detach > <absolute workspace path>/.werkmeister/logs/pr-open.log 2>&1\`, or \`werkmeister pr gate --tests --detach > <absolute workspace path>/.werkmeister/logs/gate-run.log 2>&1\`. Always with \`--detach\`: Claude Code stops background jobs when the machine runs low on memory, and only a detached run survives that. If the job was stopped, give the same command again: it follows the run still going instead of starting a second one. To stop the run itself, \`kill <pid>\` with the pid in the log's first lines. The log path is absolute because the shell's cwd can drift into a code worktree, which would write the log there as an untracked file. In the reply that starts it, give the person the log's absolute path, a bare \`tail -f <absolute log path>\` line to follow it in their own terminal, and \`! tail -n 50 <absolute log path>\` for a quick look in this session (a \`!\` command's output enters the session, and a follow holds the prompt until Ctrl-C); never run \`tail -f\` from your own Bash: it never returns. Each record commit after a gate run stages the gate's logs by name, \`git -C <absolute workspace path> add '.werkmeister/logs/gate-*.log'\` (\`gate-run.log\` and the per-row \`gate-<repo>-<row>.log\` the gate writes beside it), never \`git commit -a\`. Wait for its completion notice, which carries the exit code (so add no trailing \`echo "exit $?"\`: in a background job its 0 replaces the command's), then read the log's end. Run \`pr open\` only after a \`pr gate\` log shows \`<repo>: gate passed\` for every repo. A bare \`&\` dies when the tool call returns, and \`nohup … &\` sends no notice when it ends.
4. **Only \`werkmeister pr open\` opens PRs.** \`gh pr create\`, \`/create-pr\` and \`finishing-a-development-branch\` are blocked inside a workspace.
5. **Auto-fix is always on.** \`werkmeister pr watch\` wakes the session that opened the PR when a check fails, a review comes in or the PR conflicts with its base, with the cause in the message. A repo whose \`main\` ruleset requires conversation resolution refuses to queue a PR with an unresolved review thread, outdated ones included: once you address a thread, resolve it with \`werkmeister pr thread [repo] <thread> --fixed <sha>\`, \`--declined "<why>"\` or \`--outdated "<what changed>"\` (the wake lists each thread's id), or leave it open for the person with \`--ask "<question>"\`, which \`/check-in\` shows. Before you change code for a review comment on an open PR, run \`werkmeister pr hold [repo] "<what you are fixing>"\`: it makes the PR a draft that says why and takes it out of the merge queue, until \`werkmeister pr push\`, or \`werkmeister pr hold --done\` after a plain \`git push\` or when nothing changed, marks it ready again. On a conflict, rebase onto \`origin/<base>\`; never merge the base into the branch, or GitHub can't rebase-merge it. \`git -C <worktree path> fetch origin <base>\`, then \`werkmeister pr rebase [repo]\` does the rebase and, when the branch changes a \`linguist-generated\` file, runs the repo's registry \`regenerate:\` at each commit and amends it in; if it stops on a conflict it aborts, names the files and prints the steps to finish by hand: run them as printed. A conflict in a generated file (a snapshot, a lockfile): take the base's copy and regenerate it with the repo's generator (\`.werkmeister/werkmeister-context.md\` names it); never hand-merge it. A rebase over your own per-ticket commits that each change a generated file: when the repo has a registry \`regenerate:\`, \`werkmeister pr rebase --autosquash [repo]\` folds the \`fixup!\` commits and regenerates at each commit, in a throwaway container of the service's image under a temporary HOME (it asks first); otherwise give the file \`merge=union\` in \`.gitattributes\` (when it holds one entry per line) and run it as \`git rebase --autosquash <base> --exec '<build> && <regenerate> && git commit --amend --no-edit -a'\`, so each step regenerates the file. After a rebase that applied cleanly too, a generated file both sides changed is line-merged and can be stale: regenerate it the same way and amend it into its ticket's commit (\`pr open\` does both after its own rebase when the repo has a registry \`regenerate:\`; its base row names each file \`.gitattributes\` marks \`linguist-generated\` that it could not regenerate). Then push it with \`werkmeister pr push [repo]\`: it force-pushes with a lease on the PR head the conflict wake saw (the PR file's \`conflict_head:\`, never \`origin/<branch>\` as fetched), and refuses anything but this workspace's own clean branch with no merge from its base. A failed check's fix in a grouped PR goes the same way: fold it into its ticket's commit (\`git commit --fixup <sha>\`, then \`werkmeister pr autosquash [repo]\`; when the fixup changes a file \`.gitattributes\` marks \`linguist-generated\` and a service of the repo has a registry \`regenerate:\`, \`werkmeister pr rebase --autosquash [repo]\` instead, which asks first and regenerates at each commit) and \`werkmeister pr push [repo]\`, which with no \`conflict_head:\` leases on the PR head it reads and refuses a rewrite that drops or adds a commit. Run it as a plain command from the workspace root: no \`cd … &&\`, no pipe, no redirect. A Claude Code allow rule matches only when every segment of the line matches, so any extra segment sends the whole line to auto mode's classifier, which can refuse it as a force-push. If it refuses because origin moved, someone pushed to the PR: fetch the branch, rebase keeping their commits, and ask the person to force-push with the command it prints; never edit \`conflict_head\`. Before the push, run only the tests the fix reaches. After it, wait for the automated review of that commit (its check has finished in \`gh pr checks <url>\`; a clean review may post no comment), read its summary comment and the unresolved threads for that commit (the check is green whatever it found, and an edited summary sends no wake), then run \`werkmeister pr gate --tests\` once. The summary names its commit; a green check whose summary says the review stopped before it finished is not a review: rerun it (\`gh run rerun <run id>\`), and treat one that stops again like a review that is not in. \`pr watch\` sends no wake for a clean review, so wait in this turn: run \`gh pr checks <url> --watch\` in the foreground with your longest call timeout. Run it again if it times out, or ends before the review's check is listed and finished for your commit (\`gh pr view <url> --json headRefOid\`), until 20 minutes after the push. A non-zero exit can mean another check failed, or none is listed yet. When the review finds something to fix, fix and push that first. A PR that gets no automated review (the repo has none, or it skips drafts or docs-only PRs): run it right after the push. A review that is not in 20 minutes after the push: run it then, and say so where the run records its review. Before you build a fix for a review comment: ${HOST_CODE_READS} Record both where the run records its review (\`review.md\` in an ICM workspace). ${SAME_KIND_TWICE} ${DESKTOP_AUTOFIX_RULE} Never turn on auto-merge.
6. **Merge is the person's act.** Tooling never merges. On a repo with a merge queue, the queue's method decides how every PR merges (\`gh api repos/<repo>/rules/branches/<base>\`, the \`merge_queue\` rule's \`merge_method\`); without one, squash is the default. A PR that needs another method says so at the top of its body, and the person merges it that way, bypassing the queue: a grouped PR (\`group\` in \`workspace.yml\`) says "Rebase and merge, not squash" and keeps its per-ticket commits (\`werkmeister pr gate\` warns when the base won't allow it); a PR whose commit SHAs must survive (e.g. a commit listed in \`.git-blame-ignore-revs\`) says "Merge with a merge commit", since squash and rebase both rewrite SHAs. A PR that must wait for a step outside the code (e.g. a ruleset applied after its CI goes green) sets \`hold: <reason>\` in its PR file: \`werkmeister pr open\` then opens it as a draft, which GitHub won't merge, with \`Don't merge until: <reason>\` at the top of the body. The session that does the step runs \`gh pr ready <url>\` and empties \`hold:\`. A PR the repo's own automation queues (a release bot's version PR) is the exception: leave it to that automation, and don't tell the person it's theirs to merge.
7. **Close out only when every PR file is \`shipped\`, \`closed\` or \`abandoned\`, and after the post-mortem:** the werkmeister \`postmortem\` skill writes \`postmortem.md\` at the workspace root. \`werkmeister workspace close\` refuses without it unless \`--skip-postmortem "<reason>"\`.

## PR file — \`${prFileDir}pr-<worktree>[-<slug>].md\`

\`<worktree>\` is the code worktree's directory name; \`<worktree path>\` is \`code/<worktree>\`, or \`<worktree>\` in a workspace created before the \`code/\` folder. \`-<slug>\` marks a follow-up PR for code written after that worktree's PR merged; \`werkmeister pr new\` writes it.

\`\`\`markdown
---
worktree: <code worktree dir>  # optional for pr-<worktree>.md; written by werkmeister pr new
repo: <owner>/<name>     # from \`git -C <worktree path> remote get-url origin\`; never the workspace repo
branch: <code worktree branch>
base: main
status: draft            # draft | approved | open | merged | shipped | closed | abandoned
url:                     # written by werkmeister pr open
merge_sha:               # written by werkmeister pr status
head_sha:                # the PR head at merge, written by werkmeister pr status; while the worktree is still on this branch, commits past it hold the PR at merged (never pushed to it)
release_packages:        # written by werkmeister pr status at merge (changesets repos only): the public packages the PR's release entries name, plus every package versioned together with one of them (a \`fixed\` group); shipped needs a <pkg>@* tag for each, else "partially released"
release:                 # release tag that shipped it, written by werkmeister pr status; \`none\` for a merged skip_release PR with no changeset (changesets repos), else set it yourself for a change that ships nothing
reason: ""              # required for closed / abandoned
skip_tests: {}           # <service>: <reason> — skips that service's test and baseline rows, its container up or down (a service that has no tests says \`test: none: <reason>\` in its registry entry instead); tests: <reason> when no service maps to the changed files
skip_release: ""        # <reason> — skips the gate's release check; a ship: tag repo still waits for its release tag unless release: none, or the merged PR has no release entry
skip_exercise: ""       # <reason> — skips the gate's exercise check, e.g. a doc deliverable with nothing to run
skip_review: ""         # <reason> — skips the gate's review check, e.g. a doc deliverable with no code to review
hold: ""                # <reason> — pr open opens the PR as a draft, body starting "Don't merge until: <reason>"; when the step is done, gh pr ready <url> and empty this (rule 6)
---
# <PR title>
<PR body: summary, test and exercise results, acceptance table, Fixes <issue>>
\`\`\`

**Quote free-text values.** \`reason\`, \`skip_*\` (each \`skip_tests\` entry too) and \`hold\` take a double-quoted string, e.g. \`skip_release: "no release entry: docs only"\`. An unquoted value that contains \`: \` is invalid YAML and \`werkmeister pr open\` fails on it.

**Acceptance table.** One row per criterion. The result cell holds exactly \`PASS\` or \`FAIL\` and nothing else; evidence goes in its own column. A criterion only the reviewer can check (it needs a real PR, the desktop app or the real machine) reads \`MANUAL\`, with why in the evidence: the gate passes it and lists it, and never \`PASS\` for a check nobody ran. Only this table takes \`MANUAL\`; exercise and review rows are PASS or FAIL. \`| criterion | PASS: repro.md §1 |\` fails the gate.

\`\`\`markdown
| criterion | result | evidence |
|---|---|---|
| gate fails fast on a bad table | PASS | stages/03_exercise/output/exercise.md §2 |
\`\`\`

${approver} Tooling writes every other status.

**Updating an open PR's text.** Change the PR file, write the text below its \`# <PR title>\` line to a file (a PR on \`hold:\` keeps its \`Don't merge until: <reason>\` first line), and send that with \`gh api -X PATCH repos/<owner>/<repo>/pulls/<n> -F body=@<file>\`, not \`gh pr edit\`: it stops on GitHub's Projects (classic) error and changes nothing. Then read the text back with \`gh api repos/<owner>/<repo>/pulls/<n> --jq .body\`.

## Words

| Term | Meaning |
|---|---|
| Test | run each touched service's registry test command; the exit code decides |
| Exercise | observe the change in this workspace's running containers; PASS/FAIL per check |
| Gate | rule 3 |
| Approve | the person sets \`status: approved\` |
| Open | \`werkmeister pr open\` creates the PR |
| Merge | the person merges it |
| Ship | the merge is part of a release — the work is done |
| Close out | post-mortem (\`postmortem.md\`), then \`werkmeister workspace close\`: record, close the issue, remove the workspace, delete merged branches |

Lifecycle: \`working → ready → pr-open → merged → shipped → closed-out\` (or \`abandoned\`).

## Commands

| Command | Does |
|---|---|
| \`werkmeister pr gate [repo]\` | run the gate, change nothing; \`pr open\` runs it too and opens nothing when it fails, so use this only to check without opening |
| \`werkmeister pr open [repo]\` | gate, push, open the PR, record its URL; \`pr watch\` then watches it (rule 5) |
| \`werkmeister pr status\` | record merged / shipped / closed from GitHub and release tags |
| \`werkmeister pr new <worktree> --slug <slug>\` | after that worktree's PR merged: cut a fresh branch from base and write a draft follow-up PR file |
| \`werkmeister pr adopt <pr-number\\|url> [repo]\` | the fix landed outside this workspace: write the PR file from that PR, then record its status |
| \`werkmeister pr adopt --no-pr "<reason>" [repo]\` | the fix is already on base with no PR: write a \`closed\` PR file with the reason |
| \`werkmeister workspace close\` | after ship: move the issue to done if shipping didn't, write \`closeout.md\`, remove the workspace, delete merged branches |
| \`werkmeister workspace abandon "<reason>"\` | give up: record the reason, move the issue to Done with the reason (\`--keep-open\`: To Do), push and keep every branch with commits of its own, remove the workspace |
| \`werkmeister workspace close --no-pr "<reason>"\` | close out as done when the work changed no repo (no PR files, clean worktrees, no commits ahead); needs \`postmortem.md\` |
| \`werkmeister workspace close --skip-postmortem "<reason>"\` | close out without a post-mortem, only when the person says to; the reason goes in \`closeout.md\` |
`;
}
