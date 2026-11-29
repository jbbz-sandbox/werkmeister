---
"werkmeister": minor
"werkmeister-core": minor
---

SW-1220: `werkmeister budget fits <workspace> [--wait] [--json]` says whether a workspace's `feature up` would be admitted now with nobody queued, using the scheduler's own sizing and admission (the Mac's load over `budget.host_load_mac` counts as doesn't fit). A fit reserves its cost for 10 minutes or until its containers run, so a session started on it counts before its first `feature up`. Exit 0 fits, 75 not yet, 1 never fits. Core exports `fitsNow`. The next-wave skill's `start-rest.sh` starts the rest of a wave in rank order as the budget fits, at most 4 sessions at once.
