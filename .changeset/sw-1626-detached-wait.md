---
"werkmeister": minor
"werkmeister-core": minor
---

SW-1626: `pr gate --detach` and `pr open --detach` wait for room in the budget up to 4 hours in all, not 30 minutes. Beside containers a person had up, a start still waits 30 minutes. A detached run that gives up says so, naming the rows it did not test, in its log and to the workspace's open session. Any gate that ends `retry later` now keeps the lint and test rows that passed, in `.werkmeister/logs/gate-rows-<worktree>.json`: the next run on the same files, base and commands starts with the others. Without `--tests` it still tests the workspace's api and web services, whose baseline rows need them up. In the SDK, `defaultDeps({ detached: true })` waits as long.
