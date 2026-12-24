// SW-926: out of fixture.ts, which sits at the 500-line limit (SW-1474).
/** What a refused option takes; one not listed here is a file under the worktree. */
export const BAD_HINT: Record<string, string> = {
  "--workflow": "--workflow: a folder under the worktree holding workflow.yaml (and stages/*.md)",
  "--workflow-in": "--workflow-in: only repo (the default is the temp HOME)",
  "--gh-mergeable": "--gh-mergeable: MERGEABLE, CONFLICTING or UNKNOWN",
  "--gh-head":
    "--gh-head: a 40-hex commit sha, or origin (the PR branch's head in the fixture's bare origin)",
  "--gh-files": "--gh-files: repo-relative paths, comma-separated, e.g. .werkmeister/services.yaml",
  "--jira-statuses":
    '--jira-statuses: up to 8 status names (letters and spaces), comma-separated, e.g. "To Do,In Progress,Done"',
  "--pr-field":
    "--pr-field: skip_release, skip_exercise, skip_review, release, status (one line) or url (https://github.com/o/<repo>/pull/<n>) =<value>",
  "--pr-line":
    '--pr-line: one raw line "<key>: <value>", key skip_release, skip_exercise, skip_review or release (status: --pr-field)',
  "--issue": "--issue: a GitHub issue as owner/repo#number, e.g. o/app#1",
  "--change": "--change: a path inside the code repo, e.g. plugins/x/y.ts",
  "--running":
    "--running: a file under the worktree, one feature<TAB>workspace<TAB>startedAt<TAB>memoryBytes<TAB>nanoCpus[<TAB>execs[<TAB>asking 0|1]] line per container",
};
