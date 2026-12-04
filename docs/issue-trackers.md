# Issue trackers

A workspace starts from an issue, and agents file the bugs they find, in the machine's
issue tracker: Jira or GitHub Issues. This page covers how to connect each one. For issue
refs, projects and the `werkmeister issue` commands, see the
[Configuration § Issue tracker](configuration.md#issue-tracker).

## What machine setup asks

`werkmeister machine setup` section **5. Issue tracker** asks one question: `jira` or `github`
(the default is your current answer, or `jira` on a first run). The answer goes to `overrides.issue_tracker` in
`~/.werkmeister/config.yaml`. What it asks next depends on that answer:

- **`github`**: nothing more. It tracks issues in every registry repo, each under the owner
  its clone's `origin` names, so the repos can belong to different orgs. Sign-in comes from `gh`; see
  [GitHub Issues](#github-issues-gh-auth).
- **`jira`**: it asks "Configure Jira credentials now?" (optional, default no). If you say
  yes, it asks for the Jira base URL, your Atlassian login email and an API token, and
  writes them to the `jira:` section. When all three are already set, it prints
  `Already configured for <email>` and asks nothing; to replace a token, edit the config
  file. See [Jira](#jira-api-token).

`werkmeister infra connect` then checks sign-in for each project's tracker, with a line
like `issue tracker · GitHub · not signed in — run: gh auth login`.

## Jira (API token)

An optional Jira API token lets Werkmeister read and write Jira over REST directly
(status pills, issue cards, briefings, `issue create`, status moves) instead of a
`claude -p` round-trip through the Atlassian MCP. `werkmeister issue ready` needs it.

Only step 1 is manual. Machine setup writes step 2 for you, and
`werkmeister infra connect` runs step 3 against `/rest/api/3/myself`. With no
credentials, reads go through the Atlassian MCP. Only placeholder values, or a token
Jira rejects, are reported as a fault.

### Steps

1. **[manual] Create an Atlassian API token**
   - Open <https://id.atlassian.com/manage-profile/security/api-tokens>
     (log in with the Atlassian account you use for your Jira site, e.g.
     your-org.atlassian.net).
   - Click **Create API token** (the plain one, *not* "with scopes": the
     unscoped token works with all REST endpoints we use).
   - Name: `werkmeister-jira` (anything memorable). Expiry: max is 1 year. Note
     the date, because you'll repeat this step then.
   - Copy the token immediately (it is shown once).

2. **Add the credentials** (or answer `werkmeister machine setup`'s prompts). The site and
   login go in `~/.werkmeister/config.yaml`:

   ```yaml
   jira:
     base_url: https://your-org.atlassian.net
     email: <your-atlassian-login-email>
   ```

   The token goes in `~/.werkmeister/secrets.env` (owner-only), never in config.yaml,
   which people and agents read to check a setting:

   ```bash
   JIRA_API_TOKEN=<paste-token-here>
   ```

   A token still in config.yaml as `jira.api_token` works and moves to secrets.env
   the next time werkmeister writes the config.

   `email` is the address on your Atlassian *account*. Email aliases may
   authenticate too, but use the canonical one if in doubt. Check your
   avatar menu in Jira.

3. **Verify** (scriptable; this is the health check):

   ```bash
   curl -s -u "<email>:<token>" \
     "https://your-org.atlassian.net/rest/api/3/myself" | jq '{displayName, emailAddress}'
   ```

   If your display name comes back, it works. A `401` mentioning policy means the org
   has disabled API tokens through an SSO policy. Werkmeister then falls back to Jira
   through the local `claude` CLI and the Atlassian MCP, so nothing breaks, but you
   don't get the fast path.

### Endpoints used

For a proxy allow-list or token scopes. Werkmeister talks to Jira REST API v2, except the `myself` check:

- `GET /rest/api/3/myself`: the health check
- `GET /rest/api/2/issue/<KEY>`: issue cards, briefings, form prefill
- `GET /rest/api/2/search/jql`: batch status lookup
- `GET /rest/api/2/issue/createmeta/<PROJECT>/issuetypes` and `POST /rest/api/2/issue`: `issue create`
- `GET` and `POST /rest/api/2/issue/<KEY>/transitions`, `POST /rest/api/2/issue/<KEY>/comment`: status moves and comments
- `POST /rest/api/2/issueLink`: "relates to" links

### Renewal

Tokens expire (max 1 year). Symptom: Jira status pills and cards quietly fall
back to the slow path, or the server log shows a `401`. Fix: repeat step 1, then paste
the new token into `JIRA_API_TOKEN` in `~/.werkmeister/secrets.env`. `JIRA_BASE_URL`,
`JIRA_EMAIL` and `JIRA_API_TOKEN` in the environment win over both files, so if
you export them, update or unset them too.

## GitHub Issues (`gh auth`)

GitHub Issues needs no token in Werkmeister's config. Every call goes through the
GitHub CLI, so the sign-in is `gh`'s own:

```bash
gh auth login                       # once per machine
gh auth status --hostname github.com
```

An issue ref is `owner/repo#n`; a bare `repo#n` takes the owner from that repo's clone's
`origin` (or the project's `tracker.org`). New issues are filed in the registry repos. `werkmeister infra connect` checks two things, and prints the
fix for each:

| Check | Fails as | Fix |
|---|---|---|
| `gh auth status --hostname github.com` | `not signed in` | `gh auth login` |
| `gh repo view <repo>` for each tracked repo | `can't read <repo>` | `gh auth refresh -s repo` |

A GitHub Projects board (`werkmeister issue ready` on a project with a board) also needs
the `read:project` scope: `gh auth refresh -s read:project`.
