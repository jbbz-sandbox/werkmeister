---
"werkmeister": patch
---

When a workspace's deny rule for a git option such as `--config` or `--output` refuses a command, the refusal now names the rule and the text that matched in most cases, and says what to do. That covers `--config` in a commit message and turbo's `--output-logs` in a loop beside `git`. The deny rules themselves don't change. Existing workspaces get it with the upgrade.
