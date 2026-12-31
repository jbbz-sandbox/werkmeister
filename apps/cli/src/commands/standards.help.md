## Description

Checks the configured standards tree for structural errors and exits 1 on any, so a malformed standards edit fails loudly instead of silently dropping out. It also checks each repo's own tree (`<repo>/.werkmeister/standards/`, for every main checkout under `paths.repos_root`) and fails when a repo module reuses a global module's `domain`, or when a repo's `standards` or `standards_remove` names a standard that no module has. A missing module prints a warning and does not fail the check when no service uses the archetype that names it, or when it is one of werkmeister's own defaults for a built-in archetype. A configured tree whose git checkout has uncommitted changes, or commits that are not on origin, also only warns: changes to the standards go by PR. It compares with what was last fetched and fetches nothing itself. A relative link in a standard, or in its `references/`, that points at nothing or leaves the repo prints a warning with its file and target, and does not fail the check. It prints the tree's path. `--tree <dir>` checks another tree in place of the configured one, such as a branch of the standards repo before you merge it. The repos' own trees are then not checked, only read for the standards a service or a repo names. In `with-fixture-workspace`, `<dir>` must be below the workspace or the fixture and hold no symlink. Unlike `werkmeister skills check`, it is not tied to a workspace.

`match` prints JSON. It names the standards tree it read: the configured one (`overrides.standards_dir`), or the one `--tree` gives. It lists every standard that is not universal, with its `summary`, `applies_to`, `task_signatures` and `references/` folder. For each file given, it lists the standards whose `applies_to` globs match it. Give files relative to the repo's root. Globs match the way the edit gate's do, against the path with the repo folder in front, and `*` and `**` both cross `/`. `--repo <checkout>` also loads that checkout's `.werkmeister/standards/`. In an autonomous workspace, `--tree` and `--repo` (for `check` too) must name a folder inside the workspace, and the `--tree` folder must hold no symlink. It changes nothing. The `standards-coverage` skill calls it.

`check` also validates the shared projects file, `.werkmeister/projects.yaml`, in the folder it checks, `--tree` included. It exits 1 on whatever makes werkmeister ignore that file: an email, a `default`, a key that looks like a secret, or a file that is not a valid `projects:` map. It names the key and never prints its value. A shared Jira project with no email is valid, and so is a folder with no such file.

`check` also validates each standard's eval cases, the folders in `<domain>/eval/`. A case fails when its `case.yaml` does not parse, when `applies_to` does not match its `file`, or when its check does not say "applied" for every `good` sample and "violated" for every `bad` one. It calls no model and runs no code from the tree: a check is a list of patterns, and each pattern gets 500 ms. An error names the file and the key, and never prints a file's text. A standard with no `eval/` folder is valid.

`edit` and `pr` change the standards by PR, from inside a workspace. `edit` fetches the standards repo, opens a worktree of it at `.werkmeister/standards-edit/` on the branch `<user>/<workspace>-standards`, and prints the folder to edit. Run again, it prints the same folder. `pr --title <title>` commits what is there, pushes it, opens the PR (or adds to the open one), prints its URL and removes the worktree. The PR is a draft while an added line holds `TODO(graduate)`. If a step fails, the edit is kept and running `pr` again finishes it. The configured checkout is never edited, and `werkmeister workspace close` refuses while an edit is not published. When the configured tree is not in a git checkout with an `origin`, `edit` says so and exits 1.

## Examples

```bash
werkmeister standards check
werkmeister standards check --tree ./standards
werkmeister standards match --repo . apps/werkmeister-dashboard/src/lib/browser-ui.ts
werkmeister standards edit
werkmeister standards pr --title "testing: no sleeps in tests"
```
