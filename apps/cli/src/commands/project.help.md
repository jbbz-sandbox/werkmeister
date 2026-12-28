## Description

Manages the projects under `projects:` in `~/.werkmeister/config.yaml`. Each project names an issue tracker: a Jira site (with an account email and, optionally, one project key) or GitHub (an org and/or repos), plus an optional board. Every workspace records its project.

- `list` shows each project's tracker, site or org, key or repos, board, and which is the default; `--json` prints `[{ name, tracker, site?, email?, key?, org?, repos?, board?, default }]`.
- `add` asks for whatever its flags leave out; with no `--jira-site`, `--github-org` or `--repo` it walks through the whole flow. For a Jira project it then lists the project's boards (`GET /rest/agile/1.0/board`) to pick one, and that board's columns to pick the one that means ready to start. If Jira can't list them it asks for the board id and column instead. A site the `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN` variables point at uses them and asks no token. A Jira site with no API token yet asks for one (hidden), signs in with it (`GET /rest/api/3/myself`) and saves nothing if Jira refuses; the token goes to `secrets.env` as `JIRA_API_TOKEN_<SITE>`. A site that already has a token offers its email and skips the token question. The first project becomes the default; `--default` moves it. `add <name>` of an existing Jira project whose site has no token asks for the token only, checks it the same way and changes nothing in config.yaml; any other existing name is refused. After adding a project it prints what `werkmeister machine config --check` reports; the project stays saved either way.
- `add` also completes the projects your organization shares in `<standards_dir>/.werkmeister/projects.yaml`. With no name it offers the ones you haven't completed; `add <name>` of one asks only for what is missing (on Jira, your email, and the token when the site has none). Flags override its shared fields. Only what differs from the shared entry is written to config.yaml.
- `remove` refuses while a workspace records the project, and names those workspaces. A site's token stays in `secrets.env`. On a shared project it removes only your own settings.
- `default` makes a project the default.
- `env` prints `export` lines for a Jira project's `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN`, single-quoted, for scripts and `curl`; it fails for a GitHub project. It prints the token: use it only inside `eval "$(…)"`, and never run it bare in an agent session, where the token would land in the transcript.

## Examples

```bash
werkmeister project add
werkmeister project add acme --jira-site acme.atlassian.net --email me@acme.com --key AC
werkmeister project add web --github-org acme --repo acme/web --board-id 7 --ready Ready --default
werkmeister project list --json
eval "$(werkmeister project env acme)"
werkmeister project remove web
```
