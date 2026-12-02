---
"werkmeister-core": patch
"werkmeister": patch
---

One live Claude session per workspace (SW-1369). The SessionStart hook records the session's `claude`/`codex` pid. A session that starts while another one in the workspace is alive is told which session holds it (and the question that session is waiting on, if any), and stays read-only (every tool except reads is denied) until the holder exits; then it carries on as the holder. A record whose pid has died is cleared at the next session start, so a crashed session blocks nothing. Headless turns (`claude -p`, `claude-send`) are never held.

New `werkmeister internal session-live <dir>`: exits 0 and names the holder when the workspace has a live session, with or without `--remote-control`. next-wave's `start-rest.sh` uses it instead of `pgrep --remote-control`: it skips a workspace that already has a live session, counts such sessions toward `--cap`, and confirms a start by it.
