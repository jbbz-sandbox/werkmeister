---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1510: a `with-fixture-workspace … --then pr watch` run reads clean: the fake `gh` answers `run list` and a PR's inline comments with none, so the "merge queue runs unread" and "inline review comments unread" lines are gone.
