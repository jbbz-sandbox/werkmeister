// SW-926: out of fixture.ts, which sits at the 500-line limit (SW-1474).

/** Why a file flag refused *file*, which is under none of the folders it may read, *base*, or is one of their secrets (SW-1083, SW-1241). */
export function outsideHint(flag: string, file: string, base: string): string {
  return `${flag}: a file under the worktree or the workspace, never an .env*, a .git or the workspace token; ${file} is not one under ${base} (as this process sees them): pass it relative to either`;
}

/** What a refused option takes; one not listed here is a file under the worktree or the workspace. */
export const BAD_HINT: Record<string, string> = {
  "--no-wait":
    "--no-wait: skips the wait for host load and free memory; once, anywhere before the werkmeister args",
  "--services, --fragment, --fragment-change, --change-base, --change-branch":
    "--services, --fragment, --fragment-change, --change-base, --change-branch: a file under the worktree or the workspace, e.g. stages/<stage>/output/<file>",
  "--workflow":
    "--workflow: a folder under the worktree or the workspace holding workflow.yaml (and stages/*.md)",
  "--workflow-in": "--workflow-in: only repo (the default is the temp HOME)",
  "--platform":
    "--platform: only darwin; the steps' CLI reads as macOS, the fixture's own setup doesn't",
  "--mac-load":
    "--mac-load: the 1, 5 and 15 min load the steps' CLI reads, 0 to 9999, with --platform darwin (default 0)",
  "--gh-mergeable": "--gh-mergeable: MERGEABLE, CONFLICTING or UNKNOWN",
  "--then-stop":
    "--then-stop: <feature>, a step after which the fake docker no longer shows that --running feature, followed by --then or the end",
  "--gh-head":
    "--gh-head: a 40-hex commit sha, or origin (the PR branch's head in the fixture's bare origin)",
  "--config ingress:":
    "--config ingress: the file may set ingress.local_domain and ingress.remote_domain, each a DNS domain, e.g. local.example.test",
  "--gh-files": "--gh-files: repo-relative paths, comma-separated, e.g. .werkmeister/services.yaml",
  "--config projects:":
    "--config projects: the file may add projects as config.yaml holds them, e.g. { other: { tracker: { id: github, org: o }, repos: [app] } }; a Jira one takes site: fake, which --jira answers",
  "--config overrides:":
    "--config overrides: the file may set only overrides.standards_dir, an organization folder under the worktree or the workspace, copied into the fixture, or a path in the fixture, e.g. '{{repos_root}}/app'",
  "--jira-statuses":
    '--jira-statuses: up to 8 status names (letters and spaces), comma-separated, e.g. "To Do,In Progress,Done"',
  "--then-anyway":
    "--then-anyway: a --then step that runs even when an earlier step failed; each step's exit code is printed, and the run exits with the last one's",
  "--pr-field":
    "--pr-field: skip_release, skip_exercise, skip_review, release, status (one line) or url (https://github.com/o/<repo>/pull/<n>) =<value>",
  "--issue-body":
    "--issue-body: a file whose text the fake gh's issue view gives as the --issue issue's body",
  "--issue-title": "--issue-title: that issue's title",
  "--issue-comments":
    "--issue-comments: a file holding a YAML list of comment texts for that issue, oldest first",
  "--pr-line":
    '--pr-line: one raw line "<key>: <value>", key skip_release, skip_exercise, skip_review or release (status: --pr-field)',
  "--issue":
    "--issue: a GitHub issue as owner/repo#number, e.g. o/app#1, or with --jira a Jira key, e.g. SW-595",
  "--change": "--change: a path inside the code repo, e.g. plugins/x/y.ts",
  "--dirty":
    "--dirty: a path inside the code repo left with an uncommitted change, e.g. packages/lib/x.ts; repeat for more",
  "--running":
    "--running: a file under the worktree or the workspace, one feature<TAB>workspace<TAB>startedAt<TAB>memoryBytes<TAB>nanoCpus[<TAB>execs[<TAB>asking 0|1]] line per container",
  "--workspace": "--workspace: a file under the worktree or the workspace, holding a YAML mapping",
  "--config": "--config: a file under the worktree or the workspace, holding a YAML mapping",
  "--workspace-field":
    '--workspace-field: <key>=<value>, the value one YAML scalar or list, e.g. issue_id=SW-2, autonomous=true or \'labels=[a, b]\'; quote empty text or text holding ": " or " #", e.g. \'task="fix: x"\'',
  "--services-from":
    "--services-from: <file> <svc>[,<svc>]..., a repo's .werkmeister/services.yaml and the services to take from it, their current path, type, test, validate and internal_port rows in place of a --services file",
};
