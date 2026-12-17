---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1470: main-branch coverage from two repos that both have a package of the same name no longer keeps only one. `metrics rebuild` records each CI coverage row's GitHub repo, and the Metrics tab and `metrics-trends` key such a package as `<owner>/<repo>/<package>`, so each repo gets its own row and the coverage means count both. A name only one repo has keeps its plain key.
