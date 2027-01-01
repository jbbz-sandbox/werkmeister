---
"werkmeister": minor
---

New suite for `werkmeister eval run`: `replay` gives the agent real werkmeister tickets that already merged, each started from the commit before its fix and scored with the fix's own tests. The agent's copy of the repo holds no later commit, and the ticket text is the one from before the work began. It needs network access and `pnpm`. Every eval session now runs without Claude Code's web tools.
