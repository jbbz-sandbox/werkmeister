---
"werkmeister": patch
---

The /workspaces pane and each session's band no longer start a fresh werkmeister-core node process on every refresh (SW-1283). Each session now keeps one long-lived core child for its polled reads, which answers on a private Unix socket. Before, each poll cost about a second of CPU, around 2 cores with seven sessions open. The child restarts when it exits or when the CLI is rebuilt or upgraded. Button actions (connect, close-out, create) still run in a child of their own.
