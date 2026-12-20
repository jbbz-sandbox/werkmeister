# Add a repo and a project

This page takes you from a new git repo and a new tracker project to a workspace whose service container runs. Follow the sections in order. Each one links to the page with the full detail.

::: tip
Using Claude Code? Run `/werkmeister:setup`. It adds your repos and projects with you and creates your first workspace.
:::

You need werkmeister set up first: see [Quick start](quick-start.md).

## 1. Prepare the repo

- **Put it under `paths.repos_root`** (`~/repos` by default). `werkmeister registry sync` only looks for fragments there.
- **Give it an `origin` remote and push the default branch.** A workspace branch is cut from `origin`: its `HEAD`, else `origin/main` or `origin/master`.

```bash
git -C ~/repos/<repo> remote add origin <url>
git -C ~/repos/<repo> push -u origin main
```

## 2. Generate the fragment

A fragment is the file `<repo>/.werkmeister/services.yaml`. It tells werkmeister how to run the repo's services in a container.

```bash
werkmeister machine detect ~/repos/<repo> --dry-run   # read the report first
werkmeister machine detect ~/repos/<repo>             # asks, then writes (--yes skips the question)
```

Detect marks every value it guessed with a `# guessed: <why>` comment. Find them all:

```bash
grep -n "# guessed:" ~/repos/<repo>/.werkmeister/services.yaml
```

Fix each value, then delete its comment. Check these fields by hand even when they aren't marked:

| Field | What to check |
|---|---|
| `type` | `api`, `web`, `library`, `cli` or `extension`. See [section 3](#3-a-repo-that-is-not-a-web-service) for anything that doesn't serve pages or an API. |
| `internal_port` | The port the process listens on inside the container. With no port in any file, detect guesses `3000`. |
| `image` and `dockerfile` | A single-stage Dockerfile with `RUN`, `COPY` or `ADD` gives `dockerfile:` and a `<repo>:local` image, so its steps are built. With no Dockerfile and no `package.json`, detect guesses `alpine:3`: set the image you develop on. |
| `test` | The report prints `no test command found` for a service with none. Set a command that passes, or `test: "none: <reason>"`. |
| `health_endpoint` | A path that answers once the service is up, without a login. `""` means a TCP check on `internal_port`. |

Re-running detect only adds keys the file doesn't have, so your edits stay. The [checklist in Setting up a repo](repo-setup.md#checklist) lists more mistakes to look for, and [Registry fragments](registry-fragments.md#writing-a-fragment) describes every field.

## 3. A repo that is not a web service

A CLI, a folder of scripts or a container that only idles has no page or API to check.

- **`type`:** use `cli` for a command-line tool, scripts or an idle container. Use `library` for a package that runs no process. Detect guesses `cli` when it finds no port, or when the command is only `sleep infinity`, and asks you to confirm it.
- **Port and healthcheck:** set `health_endpoint: ""`. Every service gets a healthcheck, and `""` makes it a TCP connect to `internal_port`. If the process listens on a port, set `internal_port` to it.
- **A container that only idles** (`sleep infinity`) fails that check when its image has `nc` or `bash`, as most images do. `werkmeister feature up` still starts it and `werkmeister feature status` shows it `unhealthy`. But `werkmeister feature up --service <name>` and `werkmeister pr gate` wait for each service to be healthy, so they stop there. Until idle services skip the check, give the container a process that listens on `internal_port`, so the gate can start it.
- **`validate:`:** write how to check a change by hand, such as the command to run and the output to expect. A CLI has no URL to check. See [Test commands and validation guidance](registry-fragments.md#test-commands-and-validation-guidance).

## 4. Register the repo

Commit `.werkmeister/services.yaml` and push it to the default branch. Then merge it into the machine registry:

```bash
werkmeister registry sync
werkmeister registry --check   # prints "Registry is up to date."
```

A duplicate service name or `port_offset` fails the sync and names both repos.

If the repo still doesn't show up, look in `~/.werkmeister/services.local.yaml`. A repo named under `disabled_fragments:` there is left out of the merge on this machine, along with its local overrides.

## 5. Workspaces read the fragment from their own worktree

A workspace builds its compose file from the fragment on its own branch, not from your checkout in `~/repos`. So editing the fragment in `~/repos/<repo>` doesn't change a workspace you already made.

To change a running workspace, edit the fragment on that workspace's branch, then run `werkmeister workspace init` and `werkmeister feature up`. Or make a new workspace after the change merges and you run `werkmeister registry sync`.

## 6. Add the tracker project

A project is where a workspace's tickets come from. For the config it writes, see [Configuration § Projects](configuration.md#projects).

### Jira

Create an API token first: [Issue trackers § Jira](issue-trackers.md#jira-api-token). Then run:

```bash
werkmeister project add <name>
```

It asks, in order:

1. The tracker: `jira` (the default) or `github`.
1. The Jira site and your account email.
2. The project key.
3. The API token, only when the site has none yet. It signs in with the token before saving anything.
4. A board, from the boards Jira lists for the project, or `none`.
5. The column that means ready to start, from that board's columns.

If Jira can't list the boards, it warns and asks you to type the id. When you pass `--jira-site` (or another tracker flag), nothing more is asked: give the key with `--key`, and the board with `--board-id` and `--ready`.

After saving, it prints whether `config.yaml` passes `werkmeister machine config --check`.

**Status names.** werkmeister moves an issue to `In Progress`, `In Review` and `Done` by default. A team-managed Jira project often has no `In Review`. `project add` doesn't ask about this, so add it to the project in `~/.werkmeister/config.yaml`:

```yaml
projects:
  <name>:
    issue_statuses: { in_review: <a status the project has> }   # or null to skip that move
```

The other points you can rename are `in_progress`, `merged`, `done` and `abandoned`.

::: info Not checked yet
`werkmeister machine config --check` doesn't yet compare `issue_statuses` with the project's workflow. A name the project doesn't have only shows when the issue's status doesn't move.
:::

**The default project.** Pass `--default`, or run `werkmeister project default <name>` later. A workspace with no issue and no mapped repo takes the default project.

**Map the repo.** Add the repo's checkout name to the project's `repos:` list in `~/.werkmeister/config.yaml`. `project add` doesn't write this key:

```yaml
projects:
  <name>:
    repos: [<repo>]
```

A workspace made from that repo with no issue then takes this project. This is not GitHub's `tracker.repos`, which lists `owner/repo` issue scopes. See [A repo's project](configuration.md#a-repos-project).

### GitHub Issues

```bash
werkmeister project add <name> --github-org <org> --repo <owner/repo>
gh auth login
```

Sign-in is the GitHub CLI's own. See [Issue trackers § GitHub Issues](issue-trackers.md#github-issues-gh-auth).

## 7. Create the first workspace

```bash
werkmeister workspace new <feature> --issue-id <KEY-1> --repos <repo>
```

With no issue, leave out `--issue-id`. The workspace takes the project whose `repos:` lists the repo, else the default project. `--project <name>` always decides.

Then start it and check the service:

```bash
cd <workspaces_root>/<workspace>
werkmeister feature up
werkmeister feature status
```

The service's container should be running. [Create a workspace](tasks/create-workspace.md) shows the other ways to create one: the dashboard, the Claude Code pane and MCP.

## 8. Troubleshooting

| Message | Cause | Fix |
|---|---|---|
| `Cannot make a worktree of:`, then `` <repo> has no `origin` remote `` | The repo has no `origin` remote. | Run the `git remote add` and `git push -u` line it prints. |
| `Could not determine default branch for <repo>` | `origin` exists, but its default branch was never pushed. | `git -C <repo> push -u origin main`, then `git -C <repo> remote set-head origin --auto`. |
| `Not written: the generated fragment failed validation:` | The fragment detect made breaks a merge rule, such as a service name or `port_offset` another repo already uses. One line per problem follows. | Fix the key it names in the existing file, or write it by hand, then re-run detect. |
| `repos map to more than one project` | The workspace's repos are mapped to different projects. | Pass `--project <name>`. |

For a container that won't start or a URL that doesn't answer, see [Troubleshooting](troubleshooting-advanced.md).
