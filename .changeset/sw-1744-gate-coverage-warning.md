---
"werkmeister": minor
---

`werkmeister pr gate` can warn about a coverage drop before the PR opens. A repo turns it on with `coverage_check: { workflow: ci.yml, max_drop: 1 }` under `repo:` in `.werkmeister/services.yaml`. After the test rows, the gate compares each package's lines % with the `coverage-summary` artifact of main's nearest merge-queue run and names each package that fell by more than the limit. It never fails the gate, and says so when there is no baseline.
