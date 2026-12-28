---
"werkmeister": minor
---

The `/workspaces` pane and the band above the prompt no longer each sweep Docker and every workspace on their own (SW-1305). Their timers ask the daemon, which answers all of them from one sweep up to 4 s old (25 s for CPU and memory); a press still gets a fresh one. After 5 minutes with no prompt, turn or press a session's band refreshes once a minute and its pane every 30 s, until the next one. With the daemon or Docker down they read by themselves, as before. The `status` and `resources` tools take an optional `maxAgeMs`, and a `status` that can't reach Docker now carries the code `DOCKER_UNREACHABLE`, so VS Code can say so.
