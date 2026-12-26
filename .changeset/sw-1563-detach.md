---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1563: `werkmeister pr gate --detach` and `werkmeister pr open --detach` run outside the Claude Code session that starts them, so the run survives Claude Code stopping background jobs under low memory. The command follows the run's log and returns its exit code; the same command given again follows a run still going. The generated PR rules now use `--detach`.
