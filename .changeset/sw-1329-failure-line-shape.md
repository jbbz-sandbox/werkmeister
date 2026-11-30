---
"werkmeister-core": patch
---

`pr gate` matches a failed test by its line shape for every marker (node:test `✖ name`, vitest `× name` and `FAIL  file`, after turbo's `<pkg>:<task>: ` prefix), not by × or FAIL anywhere in the output. A passing test whose name holds × or FAIL no longer blocks the SW-744 retry of a row whose only error is vitest's worker RPC timeout, and the failing-test lines above a red row's tail leave such passes out. A turbo-prefixed `Test Files  N failed` summary beside that timeout now fails the row instead of retrying it (SW-1329).
