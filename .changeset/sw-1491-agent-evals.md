---
"werkmeister": minor
---

New `werkmeister eval run <suite> --cap-usd <n>` gives a real Claude Code agent a fixed set of small tickets in throwaway workspaces and scores each run: whether the ticket was done, how the gate and the process went, which standards were followed, and tokens, cost and context. `werkmeister eval compare <a> <b>` prints what changed between two runs. `werkmeister pr gate --json` and the `workspace-pr` tool now also list every check in `gates`.
