---
"werkmeister": patch
---

`werkmeister pr gate` and `pr open` print a one-line reminder first when an agent runs them without `--detach`, since such a run stops when the session's background jobs do. A run in a person's terminal prints nothing new.
