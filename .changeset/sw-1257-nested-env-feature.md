---
"werkmeister": patch
---

SW-1257: inside a workspace, a bare `werkmeister feature up`, `restart` or `stop` (and the other commands that default FEATURE from a `.env`) reads only the workspace root's `.env`, never one in a subfolder. Bare `up` and `restart` refuse `FEATURE=infra` from a `.env`, as `stop` already did; pass `infra` or use `werkmeister infra up|restart`.
