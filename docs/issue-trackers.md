# Issue trackers

A workspace starts from an issue, and agents file the bugs they find, in its project's issue
tracker: Jira or GitHub Issues. Each project names its own tracker, so one machine can work on a
Jira project, a client's Jira on another site, and GitHub issues side by side. This page covers
adding projects and how each tracker signs in. For issue refs and the `werkmeister issue`
commands, see the [Configuration § Issue tracker](configuration.md#issue-tracker); for the
`projects:` shape, [Configuration § Projects](configuration.md#projects).

## Adding projects

A project is where a workspace's tickets come from. There is no machine-wide tracker: every
workspace records its project (`project:` in `workspace.yml`).

```bash
werkmeister project add            # asks for what it needs
werkmeister project add acme --jira-site acme.atlassian.net --email me@acme.com --key AC
werkmeister project add web --github-org acme --repo acme/web
werkmeister project list
```

`werkmeister machine setup` section **5. Projects** lists your projects and offers "Add a project"
in a loop, the same flow. With none, it says workspaces need at least one. `--yes` adds nothing
and warns. `werkmeister infra connect` (and `setup --check`) then prints one sign-in line per
project, like `issue tracker · acme · GitHub · not signed in — run: gh auth login`.

```mermaid
flowchart TD
    A[project add] --> B{Tracker}
    B -->|Jira| C[Site and email]
    C --> D{Site has a token?}
    D -->|no| E[Ask for the token, sign in with it]
    E -->|Jira refuses| F[Nothing saved]
    E -->|accepted| G[Token to secrets.env as JIRA_API_TOKEN_SITE]
    D -->|yes| H[Reuse the site's token]
    G --> I[Project saved to config.yaml]
    H --> I
    B -->|GitHub| J[org and/or repos, or neither for every registry repo]
    J --> I
```

- **Jira** needs a `site` and an account `email`; the project key is optional (without it the
  project holds any key on that site, but `issue ready`, triage and next-wave need one). The site
  must be `https` on the default port: Atlassian Cloud. Every Jira project needs a token; there is
  no fallback through the Atlassian MCP or the `claude` CLI.
- **One token per Jira site.** It lives in `~/.werkmeister/secrets.env` as `JIRA_API_TOKEN_<SITE>`,
  where `<SITE>` is the host upper-cased with every non-alphanumeric as `_`
  (`jory.atlassian.net` gives `JIRA_API_TOKEN_JORY_ATLASSIAN_NET`). Projects on the same site share
  it, and a second project on a site that has a token skips the token question.
  `werkmeister project add <existing>` stores a missing site token for an existing project, or
  completes an incomplete one (a migrated `main` with no site or token).
- **GitHub** takes `org`, `repos`, both, or neither (every registry repo). Sign-in is `gh`'s own;
  see [GitHub Issues](#github-issues-gh-auth).
- `werkmeister project remove <name>` refuses while a workspace records the project and names
  those workspaces. A site's token stays in `secrets.env`.

### Upgrading from one machine-wide tracker

`overrides.issue_tracker`, `overrides.issue_statuses`, the `jira:` block and a bare `JIRA_API_TOKEN`
are gone. `machine setup`, `machine config` and `machine migrate` migrate an existing machine by
themselves: they fill the site and email from `jira:`, rename the token to
`JIRA_API_TOKEN_<SITE>`, stamp `project:` into every `workspace.yml`, create a project named `main`
from the old tracker when a workspace or an empty `projects:` needs one, and then remove the old
settings. A Jira machine that never had a `jira:` block or token gets an incomplete `main`; the
migration warns, and `werkmeister project add main` supplies the site, email and token.
`overrides.werkmeister_issues_project` stays a Jira key. After upgrading, restart open Claude
sessions and the daemon (`werkmeister daemon restart`): a process started before the upgrade
doesn't know about per-project trackers.

## Jira (API token)

A Jira API token lets Werkmeister read and write Jira over REST (status pills, issue cards,
briefings, `issue create`, status moves, `issue ready`). Each Jira project needs one; the token
belongs to the project's site.

Step 1 is manual. `werkmeister project add` writes step 2 for you, and
`werkmeister infra connect` runs step 3 against `/rest/api/3/myself`. A site with no token fails
every command on it with a message naming the project, the site and `werkmeister project add`;
display callers (cards, pills, briefings) show nothing instead.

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

2. **Add the project** with `werkmeister project add` (or section 5 of `werkmeister machine setup`).
   It asks for the site and your login email, and for the token only when the site has none yet, and signs in with it before saving. The site and
   login go on the project in `~/.werkmeister/config.yaml`:

   ```yaml
   projects:
     acme:
       tracker: { id: jira, site: https://your-org.atlassian.net, email: <your-atlassian-login-email>, project: AC }
   ```

   The token goes in `~/.werkmeister/secrets.env` (owner-only), never in config.yaml,
   which people and agents read to check a setting:

   ```bash
   JIRA_API_TOKEN_YOUR_ORG_ATLASSIAN_NET=<paste-token-here>
   ```

   `email` is the address on your Atlassian *account*. Email aliases may
   authenticate too, but use the canonical one if in doubt. Check your
   avatar menu in Jira.

3. **Verify** (scriptable; this is the health check):

   ```bash
   curl -s -u "<email>:<token>" \
     "https://your-org.atlassian.net/rest/api/3/myself" | jq '{displayName, emailAddress}'
   ```

   If your display name comes back, it works. A `401` mentioning policy means the org
   has disabled API tokens through an SSO policy; Werkmeister cannot use that site, because
   there is no fallback through the Atlassian MCP.

### Endpoints used

For a proxy allow-list or token scopes. Werkmeister talks to Jira REST API v2, except the `myself` check:

- `GET /rest/api/3/myself`: the health check
- `GET /rest/api/2/issue/<KEY>`: issue cards, briefings, form prefill
- `GET /rest/api/2/search/jql`: batch status lookup
- `GET /rest/api/2/project/<KEY>/statuses`: `machine config --check`'s `issue_statuses` and `known_issues` checks
- `GET /rest/api/2/issue/createmeta/<PROJECT>/issuetypes` and `POST /rest/api/2/issue`: `issue create`
- `GET` and `POST /rest/api/2/issue/<KEY>/transitions`, `POST /rest/api/2/issue/<KEY>/comment`: status moves and comments
- `POST /rest/api/2/issueLink`: "relates to" and "blocks" links
- `PUT /rest/api/2/issue/<KEY>`, `GET /rest/api/2/field`, `GET /rest/agile/1.0/board/<id>/issue` and `PUT /rest/agile/1.0/issue/rank`: the component and rank `issue create` sets

### Renewal

Tokens expire (max 1 year). Symptom: Jira commands on that site fail, or the server log shows a
`401`. Fix: repeat step 1, then paste the new token into `JIRA_API_TOKEN_<SITE>` in
`~/.werkmeister/secrets.env`. `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN` in the
environment override a project's login, but only for the project whose `site` equals
`JIRA_BASE_URL`, so a script can never write to another site; if you export them, update or unset
them too. `eval "$(werkmeister project env <project>)"` exports all three for a project, which is
how the `triage` and `next-wave` skills get their credentials. It prints the token, so use it only
inside `eval "$(…)"`: run bare in an agent session, the token lands in the transcript.

## GitHub Issues (`gh auth`)

GitHub Issues needs no token in Werkmeister's config. Every call goes through the
GitHub CLI, so the sign-in is `gh`'s own:

```bash
gh auth login                       # once per machine
gh auth status --hostname github.com
```

An issue ref is `owner/repo#n`; a bare `repo#n` takes the owner from that repo's clone's
`origin` (or the project's `org`). New issues are filed in the registry repos. `werkmeister infra connect` checks two things, and prints the
fix for each:

| Check | Fails as | Fix |
|---|---|---|
| `gh auth status --hostname github.com` | `not signed in` | `gh auth login` |
| `gh repo view <repo>` for each tracked repo | `can't read <repo>` | `gh auth refresh -s repo` |

A GitHub Projects board (`werkmeister issue ready` on a project with a board) also needs
the `read:project` scope: `gh auth refresh -s read:project`.
