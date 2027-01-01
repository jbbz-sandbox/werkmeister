---
"werkmeister-core": minor
---

An autonomous ICM run on Claude Code now goes on in one new session just before the build stage: the stage before it ends its turn and werkmeister's Stop hook opens the next one, in the same tmux session on Linux. A run with human checks is always offered a new session there. Applies to workspaces created or re-initialised after this release.
