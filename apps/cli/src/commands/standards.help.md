## Description

Checks the configured standards tree for structural errors and exits 1 on any, so a malformed standards edit fails loudly instead of silently dropping out. It also checks each repo's own tree (`<repo>/.werkmeister/standards/`, for every main checkout under `paths.repos_root`) and fails when a repo module reuses a global module's `domain`, or when a repo's `standards` or `standards_remove` names a standard that no module has. An archetype no service uses that names a missing module prints a warning and does not fail the check. So does a configured tree whose git checkout has uncommitted changes, or commits that are not on origin: changes to the standards go by PR. It compares with what was last fetched and fetches nothing itself. It prints the tree's path. `--tree <dir>` checks another tree in place of the configured one, such as a branch of the standards repo before you merge it. The repos' own trees are then not checked, only read for the standards a service or a repo names. In `with-fixture-workspace`, `<dir>` must be below the workspace or the fixture and hold no symlink. Unlike `werkmeister skills check`, it is not tied to a workspace.

`match` prints JSON. It names the standards tree it read: the configured one (`overrides.standards_dir`), or the one `--tree` gives. It lists every standard that is not universal, with its `summary`, `applies_to`, `task_signatures` and `references/` folder. For each file given, it lists the standards whose `applies_to` globs match it. Give files relative to the repo's root. Globs match the way the edit gate's do, against the path with the repo folder in front, and `*` and `**` both cross `/`. `--repo <checkout>` also loads that checkout's `.werkmeister/standards/`. It changes nothing. The `standards-coverage` skill calls it.

## Examples

```bash
werkmeister standards check
werkmeister standards check --tree ./standards
werkmeister standards match --repo . apps/werkmeister-dashboard/src/lib/browser-ui.ts
```
