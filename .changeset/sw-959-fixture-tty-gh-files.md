---
"werkmeister": patch
"werkmeister-core": patch
---

`with-fixture-workspace --tty` passes a terminal's stdin to each step (it refuses a stdin that is not a terminal), and `--gh-files <path>[,<path>]...` sets the fake gh's PR `files`, so the fixture reaches SW-891's person path and SW-892's registry sync on merge (SW-959).
