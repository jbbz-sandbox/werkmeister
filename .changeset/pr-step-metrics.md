---
"werkmeister": minor
"werkmeister-core": minor
---

The metrics log now records each pull request's own steps at GitHub's times: ready or draft, reviews, in and out of the merge queue, and when the release batch that shipped it was queued. The `metrics` report and the Flow tab split Working by ICM stage, PR open by step and Awaiting release by batch, each with its own p50 and p90. `werkmeister metrics rebuild` fills in earlier pull requests.
