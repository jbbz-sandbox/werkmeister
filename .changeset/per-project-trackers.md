---
"werkmeister": minor
---

Every workspace's tickets now come from a project, and each project has its own tracker. A Jira project carries its own Atlassian Cloud site (https, default port) and email, with one API token per site in `secrets.env` as `JIRA_API_TOKEN_<SITE>`; a GitHub project takes an `org`, `repos`, both or neither. Add, list, remove and default them with the new `werkmeister project` command (`project env <name>` exports a project's Jira login for scripts), and in `machine setup` section 5, which is now "Projects" (`--check` shows one sign-in line per project). The triage and next-wave skills get their Jira credentials through `project env`.

Existing machines migrate by themselves in `machine setup`, `machine config` and `machine migrate`: the `jira:` site and email move onto the project, the token is renamed, every workspace gets its `project:` stamped, and the old machine tracker becomes a project named `main` when one is needed. A Jira machine that never had a token gets an incomplete `main`; `werkmeister project add main` completes it.

Removed: `overrides.issue_tracker`, `overrides.issue_statuses` (now `issue_statuses` on a project), the `jira:` block, a bare `JIRA_API_TOKEN` in `secrets.env` and the Atlassian MCP / `claude` CLI fallback. `JIRA_BASE_URL` / `JIRA_EMAIL` / `JIRA_API_TOKEN` in the environment now apply only to the project whose site is `JIRA_BASE_URL`. An issue ref that fits two projects is an error asking for `--project`.

After upgrading, restart open Claude sessions and the daemon (`werkmeister daemon restart`): a process started before the upgrade doesn't know about per-project trackers.
