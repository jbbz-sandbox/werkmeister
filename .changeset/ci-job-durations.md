---
"werkmeister-core": minor
"werkmeister": minor
---

SW-1221: a new `ci.job` metrics event. When `pr status` or `pr watch` logs a PR head's `ci.result`, it also logs one `ci.job` per GitHub Actions job of that head, with the Actions `run` id, the `job` name, `duration_ms` from the job's start to its end, and `result` ok or error. The times come from the PR's check list the pass already reads, so no extra `gh` call is made. The event is described in the events schema.
