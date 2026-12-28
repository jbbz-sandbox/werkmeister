---
"werkmeister": minor
---

VS Code cards change within 2 seconds of a container, stage, prompt or permission change (SW-1612). The daemon pushes each change over a new event stream, `GET /api/events/stream`, instead of the extension asking every 5 seconds. While the stream is down, for example during a daemon restart, the view checks every 15 seconds and says so.
