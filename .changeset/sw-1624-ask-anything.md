---
"werkmeister": patch
---

An interactive workspace now tells the agent to ask anything it needs from the person through the harness's question tool, in the turn it finds out it needs it (SW-1624). The stage contracts tied the tool to the stage's check, a hand-off and an open review finding, so a decision found mid-stage could sit in a status update. An icm workspace says it in every human check, a jit workspace in a new `## Asking the person` section of `AGENTS.md`. Nothing changes for an autonomous run, which records its decisions, or for a harness with no question tool. An existing workspace gets the text when `werkmeister workspace init` next regenerates its files.
