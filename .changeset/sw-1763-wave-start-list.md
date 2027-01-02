---
"werkmeister": minor
"werkmeister-core": minor
---

The werkmeister daemon now keeps the list of wave sessions waiting to start, so a wave goes on starting after the session that ran `/next-wave` closes or the daemon restarts. `werkmeister budget starts add <workspace>... [--cap <n>]` hands the workspaces over in start order, and `remove`, `pause`, `resume` and `clear` change the list. `werkmeister budget status` and the workspaces pane show each one with the reason it waits. New in the SDK: `sessionStarts`. `/next-wave` no longer uses `start-rest.sh`, which is removed.
