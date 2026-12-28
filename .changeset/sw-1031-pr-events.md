---
"werkmeister": minor
---

VS Code cards show a merge, failed check, review, conflict or merge-queue change within seconds when GitHub ingest is set up (SW-1031), without ↻ Refresh PRs. Without ingest, or while the daemon is away, the view reads PRs every 2 minutes, says so, and shows the button. The daemon also keeps receiving GitHub events while a `pr watch` pass runs, so a long auto-fix no longer holds back the events behind it.
