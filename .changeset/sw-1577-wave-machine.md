---
"werkmeister": minor
"werkmeister-core": minor
---

One wave can run on several machines. Set `next_wave: { machine: <name> }` in `~/.werkmeister/config.yaml`, and `werkmeister issue ready` and `/next-wave` leave out work labelled `wave-<other machine>`. `/triage` proposes a machine per group from `next_wave.machines` and writes the labels after you approve. `werkmeister machine config --check` validates the setting. With no setting, nothing is left out. This replaces a hand-written "Two-machine waves" section in the root `CLAUDE.md`.

On Jira, `issue ready` now reads every ready issue instead of the first 100, and `listReady` returns each issue's `labels`.
