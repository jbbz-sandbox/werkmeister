---
"werkmeister-core": patch
---

A `stages/*/output/pr-*.md` with no frontmatter, or with frontmatter that has none of `repo:`, `branch:` or `adopted:` (which `pr adopt --no-pr` writes), is no longer read as a PR file. Frontmatter that is unclosed or not valid YAML still fails loudly, as before. A helper such as `pr-<repo>-body.md`, a PR body written for a hand-opened PR, used to be read as a PR file for a repo that doesn't exist, or broke `pr status`, `pr open` and `pr adopt` with "PR file needs YAML frontmatter". It also hid the workspace's real PRs from `check-in`. Now `pr status`, `pr open`, `pr adopt` and `check-in` skip it with a warning, and `check-in` no longer lists it as a draft gate (SW-1440).
