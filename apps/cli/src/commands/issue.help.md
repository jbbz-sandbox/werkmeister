## Description

Reads or updates one issue in this machine's tracker (`werkmeister machine setup` picks it).

- `view` prints the issue's briefing, its Jira attachments listed by name, size and type; `--json` prints it as JSON. `--attachments <dir>` also saves each attachment into `<dir>` (created if missing) under its own file name, prefixed with its id when that name is taken; it fails on GitHub, whose files are links in the body.
- `update` moves its status and/or adds a comment; at least one is required.
- `create` files a new issue and prints its URL. `--project` takes a Jira key or a project's name, which files under its key. A key is filed on the site of the project that holds it: the workspace's own project first, then a specific key beats a project with no key, which beats the default. A key two projects hold is an error naming them: pass `--project <name>`. `--relates <key>` (repeatable) then links it "relates to" each key and prints each link; every key's format is checked (exactly one key per value, no comma lists; not that it exists) before the issue is filed. Only trackers with an API path (Jira); file GitHub issues with `gh issue create`.

  It then places the issue. The component is `--component`, else the one whose paths cover the files the body names. On a project with a `board:` it ranks just below the issues it relates to, else at the bottom of its priority; `--blocks <key>` links it and ranks it above that issue, `--blocked-by <key>` below it. It joins an open group with the same component, work type and named function, unless `--no-group`. A body that says "Depends on KEY" needs `--blocked-by KEY`, or nothing is filed. After filing, a placement step that fails is a warning, exit 0. An issue filed in a `known_issues` project is not placed: it gets no component, rank or group.
- `start` moves the workspace's issue to in progress, forward only, then fetches each code worktree's base: a branch with no commits of its own is fast-forwarded, any other gets an `N commits behind <base>` line. It exits 0 when the tracker refuses or a fetch fails, so a stage never fails on it. `start <ref>` starts that issue instead; `start <ref> --attach` first records it as the workspace's issue in `.werkmeister/workspace.yml`, without rerunning `workspace init` or touching `stages/`. With no ref and no workspace issue it warns. In an autonomous workspace only the bare `start` is pre-approved.
- `ready` lists a project's open work in priority order: its board's ready column, else the open issues.
- `search <terms...>` lists a project's open issues whose text matches the words (Jira `text ~`, GitHub's issue search). A post-mortem uses it to find an open ticket for the same change. It then comments on that ticket or files with `--relates` to it, instead of filing a parallel one. When the project sets `known_issues`, its known issues that match follow, closed ones included; stderr says which project was searched, or that none is set. In Jira, `'word OR word'` matches either word.

Inside a workspace the issue reference can be left out: it is read from `.werkmeister/workspace.yml`.

## Examples

```bash
werkmeister issue view
werkmeister issue view SW-961 --attachments .werkmeister/attachments
werkmeister issue update --status "In Review" --comment "PR opened"
werkmeister issue create --project SW --type bug --title "Short summary" --body-file body.md
werkmeister issue create --project SW --type task --title "Follow-up" --body-file body.md --relates SW-292 --relates SW-263
werkmeister issue create --project SW --type bug --title "Short summary" --body-file body.md --component gate --blocked-by SW-292
werkmeister issue start SW-1071 --attach
werkmeister issue ready --json
werkmeister issue search record branch plain folder
```
