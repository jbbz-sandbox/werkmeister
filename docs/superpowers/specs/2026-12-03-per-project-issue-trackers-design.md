# Per-project issue trackers — design

Status: for approval · 2026-12-03

## Intent

Werkmeister works on many projects from one machine, and each project's tickets live in its own
tracker: a Jira project on one Atlassian site, GitHub issues under some owner, a client's Jira on
the client's own site. Today `werkmeister machine setup` asks for one machine-wide tracker
(section 5, `overrides.issue_tracker`), with one machine-wide Jira login (`jira:` and
`JIRA_API_TOKEN`). `projects:` (SW-104) exists but is hand-edited YAML, and the machine-wide
tracker is still the fallback for any workspace without a project.

**A project is where the work's tickets come from, and nothing more.** That keeps it flexible: a
workspace takes its ticket from a project and may touch any repos. Repos, standards and conventions
are not part of a project.

## Goals

- Every workspace's tickets come from a project. There is no machine-wide tracker.
- A project holds: its name, its tracker (with the Jira site and login, per project), an optional
  board, optional status names, and whether it is the default.
- People add, list and remove projects with a command and in `machine setup`, never by editing
  YAML.
- An existing machine keeps working without any manual step. Its config migrates itself.

## Non-goals

- Repos, standards, conventions, the workspace config repo or ingress per project.
- Tokens in the macOS keychain (`secrets.env` stays the one secrets file).
- Editing a project in place (`project edit`). Remove and add again for now.

## Anti-goals (a failure even if it works)

- Any token in `config.yaml`.
- A ticket silently read from, or written to, the wrong project's tracker.
- An existing workspace that can no longer find its issue after the migration.

## Approaches considered (Jira site and login per project)

- **A. On the project itself** (chosen). `tracker: { id: jira, site, email, project }`; the token
  in `secrets.env` keyed by site. Each project reads as one complete block; projects on the same
  site share one token, so rotating it is one edit.
- B. Named Jira connections (`jira_sites:`), referenced by projects. No repetition, but two things
  to manage, and a site must exist before a project can use it. Pays off only with many projects
  per site.
- C. Like A with the token in the macOS keychain. Safer at rest, but macOS-only. Fixtures, CI and
  Linux still need a file.

The person chose A.

## Design

### Config shape (`~/.werkmeister/config.yaml`)

```yaml
projects:
  werkmeister:
    tracker: { id: jira, site: https://jory.atlassian.net, email: you@jory.org, project: SW }
    board: { id: 1, ready: To Do }          # optional
    issue_statuses: { in_review: In Review } # optional; starts from the tracker's defaults
    default: true                            # optional; at most one project
  acme:
    tracker: { id: github, org: acme }      # every registry repo whose origin owner is acme
  side-work:
    tracker: { id: github, repos: [me/tool, other-co/lib] }
```

- **Jira:** `site` (https URL, no trailing slash) and `email` are required. `project` (the key) is
  optional. Without it the project holds any key on that site. `issue ready`, triage and next-wave
  need it, and say so when it is missing.
- **GitHub:** `org`, `repos`, both or neither. The scope is `repos` when given; else the registry
  repos whose clone's `origin` owner is `org` (the same origin lookup that replaced
  `overrides.github_org`, `repo_origin.ts`); with neither, every registry repo. A `board` needs
  `org`, since a GitHub Projects board belongs to one owner.
- Names stay lowercase letters, digits and single hyphens.

### Tokens

- One token per Jira site in `~/.werkmeister/secrets.env`, as
  `JIRA_API_TOKEN_<SITE>`. `<SITE>` is the site's host, upper-cased, with every non-alphanumeric
  character as `_`. Example: `https://jory.atlassian.net` gives `JIRA_API_TOKEN_JORY_ATLASSIAN_NET`.
- `loadJira()` becomes `jiraFor(project)`, returning `{ base_url, email, api_token }` for that
  project's site. Every caller (the Jira tracker, `jira-rest.ts`, setup's verify step) passes the
  project it is acting for.
- **Every Jira project needs a site, email and token** (the person's decision). The claude-CLI /
  Atlassian MCP read fallback is removed: with sites per project, one connected account could
  quietly read from the wrong site. A Jira project whose site has no token fails with a message
  naming the project, the site and `werkmeister project add` (which asks for the token).
- **Env overrides** (builder check): `JIRA_BASE_URL` / `JIRA_EMAIL` / `JIRA_API_TOKEN` stay for
  fixtures and scripts, but apply to a project only when `JIRA_BASE_URL` equals its `site`, so they
  can never send a write to another site. A new `werkmeister project env <name>` prints those three
  as `export` lines for that project; the triage scripts (`report.py`, `rank.py`, `apply.py`) and the
  next-wave skill get their credentials through it, and stop reading `jira:` / `JIRA_API_TOKEN`.

### Which project a workspace uses

Unchanged where it already works: `project:` in `workspace.yml`; else the project whose scope
holds the issue ref; else the `default: true` project; else the only project. **New:** when none
fits, it is an error that lists the projects and says `werkmeister project add`. There is no
machine-wide tracker to fall back to. `issueTracker()` with no project and no ref resolves the
same way (default, else the only one).

**When several scopes hold a ref** (builder check): a specific scope (a Jira key, or a GitHub
`org`/`repos`) beats a catch-all (no key, or neither `org` nor `repos`). Among specific scopes,
one match wins; two or more is an error naming them and asking for `--project` (or `project:` in
`workspace.yml`). The same key on two Jira sites is the same case. Among catch-alls only, the
default wins, else it is the same error. A recorded `project:` always wins, which is why migration
stamps it (below).

**Commands versus display** (builder check): commands that act on an issue (create, status moves,
`pr open`, `issue ready`) throw when no project fits. Display-only callers (`issueLink`, the VS Code
board link, `issues_report.ts`, dashboard pills) show no link instead.

### Adding projects

**`werkmeister project` command** (CLI, plus matching MCP tools):

- `project list [--json]`: name, tracker, site or owner, key or repos, board, default.
- `project add [<name>]`: interactive when flags are missing. Flags: `--jira-site`, `--email`,
  `--key`, or `--github-org` / `--repo` (repeatable), plus `--board-id`, `--ready` and `--default`.
  Jira flow: site, email, key. When the site has no token yet, it asks for one (hidden), writes it
  to `secrets.env`, and verifies the login with a live call before saving. When the site already
  has a token, it offers that site's email and skips the token question. The first project added
  becomes the default.
- `project remove <name>`: refuses while a workspace records that project, and lists those
  workspaces. Removing the last project that uses a site's token leaves the token in place, and
  says so.
- `project default <name>`: moves `default: true`.

**`machine setup` section 5 becomes "Projects".** It lists the projects, then offers "Add a
project" in a loop (the same flow as `project add`). On a machine with none, it says workspaces
need at least one, and offers to add it. `--yes` adds nothing and warns when there are none.
`--check` reports each project's sign-in, as `infra connect` already does.

### Removed settings

`overrides.issue_tracker`, `overrides.issue_statuses`, the `jira:` block and `JIRA_API_TOKEN`.
`overrides.werkmeister_issues_project` (where werkmeister's own bugs go under Jira) **stays a Jira
key** (builder check: naming a project instead broke on a keyless project). Its site and login are
those of the project with that key, else the default Jira project's.

### Migration (automatic, idempotent)

A new step in `machine migrate`, which `machine setup` and `machine config` already run. It changes
nothing once done. Rules, in order:

1. Each Jira project without `site`/`email` takes them from the `jira:` block.
2. `JIRA_API_TOKEN` is renamed to that site's `JIRA_API_TOKEN_<SITE>`.
3. **Stamp every existing workspace.** Each `workspace.yml` with no `project:` gets the project it
   resolves to today: the project whose scope holds its issue ref, else the old machine tracker.
4. **The old machine tracker becomes a project named `main`** whenever step 3 needs it, or the
   machine has no `projects:` at all. Jira: the `jira:` site and email, no key. GitHub: no `org` and
   no `repos`. It takes `overrides.issue_statuses` (and the flat alias keys) as its `issue_statuses`,
   so those workspaces keep their status names. It is `default: true` only when no project is
   already the default.
5. `overrides.issue_tracker`, `overrides.issue_statuses` and the `jira:` block are removed.
   `overrides.werkmeister_issues_project` is kept.

A Jira machine with no `jira:` block or no token (it read through the claude CLI) still gets
`main` and its stamped workspaces, but `main` is incomplete: migration warns, naming
`werkmeister project add` to supply the site, email and token, and Jira commands fail with the
same message until then. Nothing is guessed.

After migration every workspace records its project, so nothing depends on which project is the
default, and `project remove` can guard every workspace that uses a project.

### Docs

Update `docs/configuration.md` (projects section, removed keys), `docs/issue-trackers.md` (adding
projects, tokens per site), `docs/third-party.md` (the Jira and GitHub rows) and the CLI reference,
which is generated from help.

## Calls made in this design (check these)

- The migrated project is named `main`, and a migrated Jira project has no key.
- Migration stamps `project:` into existing workspaces rather than relying on the default.
- Specific scopes beat catch-alls; an ambiguous ref is an error asking for `--project`.
- Display-only callers degrade to no link; commands throw.
- `JIRA_*` env overrides apply only to the matching site; `project env` feeds the triage scripts.
- `werkmeister_issues_project` stays a Jira key.
- An incomplete migrated Jira project (no site or token) is kept and named in a warning, not
  guessed or dropped.
- Jira `project` (key) and GitHub `org`/`repos` became optional, so a project can mean "anything on
  this site" or "every registry repo".
- `werkmeister_issues_project` names a project instead of a Jira key.
- `project remove` refuses while a workspace uses the project.

## Left to the builder

File layout, the order of the work, test design, help text, and the MCP tool shapes.
