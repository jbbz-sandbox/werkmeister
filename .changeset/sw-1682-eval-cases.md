---
"werkmeister": minor
---

SW-1682: a standard can ship its own eval cases, in `<domain>/eval/<case>/`: a task, a check made of patterns, and good and bad samples. `werkmeister standards check` fails a case that does not parse, or whose check can't tell the good samples from the bad ones. It calls no model and runs no code from the tree. A standards tree with no `eval/` folder is checked as before.
