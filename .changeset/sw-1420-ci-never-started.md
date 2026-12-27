---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1420: `werkmeister pr watch` and `werkmeister pr status` now say when CI never started on a PR's head. GitHub can drop a push's event, and the PR then sits blocked with an empty check list. Once GitHub has no workflow run, check or status 5 minutes after the push, `pr watch` wakes the session with `CI never started on <head>` and the commands that push a new one (`pr rebase`, or an amend when main hasn't moved, then `pr push`), and `pr status` prints the same. If the new head gets no CI either, the session is told once to ask the person, not to push again. A PR that conflicts, or a repo with no workflow that runs on every PR to the base (a path filter counts as not every PR), gets no message.
