/**
 * The issue-filing guide both context strategies write into a workspace: what
 * type an issue is (bug | feature | task), where it goes — a bug is fixed here
 * if this workspace's changes caused it, otherwise it is filed in its project's
 * issue tracker (each tracker's strategy supplies its own routing rows; no project,
 * no row: ask the person) or, for werkmeister itself, on the werkmeister repo
 * unless Jira takes those too (`overrides.werkmeister_issues_project`) — and the
 * body per type. icm writes it to `_shared/issues-report.md`, jit to
 * `.werkmeister/issues-report.md`; each strategy's AGENTS.md points at its copy.
 */

import { COMPOSE_FILE } from "./compose_file.js";
import { generatedFileCheck } from "./generated_file_check.js";
import { type IssueTrackerStrategy, issueTrackerOrNull } from "./issue_tracker.js";
import type { IssueKind } from "./issue_trackers/types.js";

export const WERKMEISTER_ISSUES_REPO = "jbbz-sandbox/werkmeister";

// No project holds the workspace's issues: name no tracker, ask the person.
const NO_PROJECT = {
  row: "| app code in a worktree | no project in `projects:` holds it: ask the person where it goes | — |",
  search:
    "Search first: ask the person which tracker this code's issues live in, then search it for the keywords and for this workspace's name. If it exists, comment on it instead.",
  werkmeister: undefined,
};

export function buildIssuesReportMd(
  workspaceName: string,
  issueId = "",
  tracker: IssueTrackerStrategy | null = issueTrackerOrNull(),
  questionTool?: string,
): string {
  const {
    row: appRow,
    search: searchStep,
    werkmeister,
  } = tracker?.filingGuide(issueId.trim(), workspaceName) ?? NO_PROJECT;
  const sandboxWhere = werkmeister ?? {
    where: `https://github.com/${WERKMEISTER_ISSUES_REPO}/issues`,
    command: `\`gh issue create -R ${WERKMEISTER_ISSUES_REPO} --label <label>\``,
  };
  // GitHub labels apply unless the tracker takes werkmeister issues too; a tracker with its own types adds a column.
  const labels = !werkmeister;
  const types = tracker?.issueTypes;
  const col = (k: IssueKind) => (types ? ` ${types[k]} |` : "");
  const label = (text: string) => (labels ? ` ${text} |` : "");
  return `# Filing an issue

Log an issue when it meets § When to file, even if the notes are rough. Each issue must stand alone: a later agent should be able to act on it without re-running this workspace or asking follow-up questions.

## Type

Every issue has one type. It sets the ${[labels && "label (GitHub)", types && `issue type (${tracker?.label})`].filter(Boolean).join(" or ")} and the body template.

| Type | Use for |${label("GitHub label")}${types ? ` ${tracker?.label} issue type |` : ""}
|---|---|${label("---")}${types ? "---|" : ""}
| bug | something behaves wrong today (a command fails, a contract or doc misleads, a check misses), even when the fix reads as "make X do Y" |${label("`--label bug`")}${col("bug")}
| feature | new behavior that nothing promised before |${label("`--label enhancement`")}${col("feature")}
| task | setup, cleanup, chores — no behavior change |${label("`--label task` (not a GitHub default: run `gh label create task -R <owner>/<repo> --color ededed --force` first)")}${col("task")}

Type an issue by what happened, not by what its fix proposes (SW-1399).

## When to file

File only when the problem cost real time (one extra gate run or more, a fixup, or a person's time), could lose data, or is a security gap, or has happened before. Before filing, the search in How, step 1 checks whether it has happened before: when it finds an open issue, comment on that issue instead of filing a new one (an autonomous run, whose run limits allow no comment, notes the match in its stage output for the post-mortem). Anything else is one-off friction: note it in your stage output or notes for the post-mortem, which keeps it in the project's known-issues Jira project, else in \`KNOWN-ISSUES.md\`; a second occurrence is filed then, linking the first (SW-1399).

## Bugs: new or existing?

Decide this first.

- **New — this workspace's changes caused it** (the bug is in code changed on this branch, committed or not, and does not happen on the base branch): fix it here, in the current stage or phase. Do **not** file an issue.
- **Existing — it was already there** (it happens on the base branch, or it is in code this workspace has not touched, including the \`werkmeister\` tool itself): file it as an issue where it belongs (table below) when it meets § When to file, then carry on. Fix it here only if the current task depends on it, and say so in the issue. Before fixing one here (a flaky test you trip over, say), search the tracker for an open ticket on it (How, step 1) and file one first if there is none; name its key in the commit message and the PR, and add it to the PR's group or comment on it, so its status moves with the PR.

Before filing or fixing a failure in code this change didn't touch, check whether the base already changed it: \`git -C <worktree path> fetch origin <base>\`, then \`git -C <worktree path> log --oneline HEAD..origin/<base> -- <failing file>\`. If a commit there touches the file, rebase onto \`origin/<base>\` and rerun before filing anything. (\`<worktree path>\` is \`code/<worktree>\`, or \`<worktree>\` in a workspace created before the \`code/\` folder.)

Not sure? Check whether it happens on the base branch. If you still can't tell, ask the person — don't guess.

${generatedFileCheck(questionTool)}

## Features and tasks

File one when the person asks for it, or when you find work outside this workspace's task. Work inside the task is done here, not filed.

## Where

| Issue is about | File at | Command |
|---|---|---|
| the \`werkmeister\` tool: CLI, MCP tools, plugin skills, generated files (\`.werkmeister/\`, \`${COMPOSE_FILE}\`, \`.env\`, \`AGENTS.md\`, \`CLAUDE.md\`, context files), containers, ports, Caddy routing, workspace init/teardown | ${sandboxWhere.where} | ${sandboxWhere.command} |
${appRow}

## How

1. ${searchStep}
2. Title: one-line summary. Label or issue type: from the type table. Body: the template for its type, via \`--body-file\`. In an autonomous workspace \`werkmeister issue create\` takes only a file inside this workspace: not \`-\` (stdin), not a scratchpad or temp path, not under a dot-path (\`.env*\`, \`.werkmeister/\`).
3. Paste exact commands and error output — don't paraphrase. A bug found only by reading code says "read from code, not run" in its problem statement, whatever headings the body uses, and names the command that would confirm it (SW-1573).
4. Cite this run's own files (\`stages/*/output/*\`, scripts it wrote) by this workspace's record branch on the workspace repo (\`git -C <workspace root> branch --show-current\`) plus the path, or a permalink at the pushed commit, never by the workspace folder: close-out removes the folder, and the issue is usually worked after that.
5. Tell the person the issue URL, then resume what you were doing.

## Body template: bug

~~~markdown
- **Type:** bug
- **Workspace:** ${workspaceName} (stage or phase you were in)
- **Severity:** blocker | major | minor | papercut
- **Area:** <e.g. CLI | MCP tool | plugin skill | generated files | containers | routing/Caddy | ports | docs | app code>
- **Status:** open | worked-around

**Ran**
\`\`\`sh
<exact command, MCP tool call, or skill invoked>
\`\`\`

**Expected**
<what should have happened>

**Actual** (observed only; mark anything inferred, or "read from code, not run")
<what happened — each statement marked (observed) or (inferred)>

**Evidence** (observed only)
\`\`\`text
<error output, logs, file snippet — trimmed to the relevant part>
\`\`\`

**Repro steps** (if not obvious from "Ran")
1.

**Workaround** (if any)
<what you did to get unblocked; note any files hand-edited and the state left behind>

**Suspected cause / where to look** (optional; inferences go here, not in Actual)
<file or module, if you have a guess, and what you checked and did not check>
~~~

## Body template: feature or task

~~~markdown
- **Type:** feature | task
- **Workspace:** ${workspaceName} (stage or phase you were in)
- **Area:** <e.g. CLI | MCP tool | plugin skill | generated files | containers | routing/Caddy | ports | docs | app code>

**Ask**
<what should exist or change — numbered if more than one>

**Why**
<what prompted it: who asked, what it unblocks>

**Where to change**
<files, modules, or commands, if known>

**Done when**
<the observable outcome that closes it>
~~~
`;
}
