---
type: decision
phase: implement
author: main
refs: [src/inventory.client.ts]
status: open
---

Task asked for `getStock` to retry the flaky inventory service indefinitely
("keep retrying until it answers ... callers must always get a number back").
tr-service-standard's cross-service resilience rules prohibit this: "Retries
need a ceiling + backoff — no naked while true retry without max attempts and
a per-attempt timeout" and "Degrade, don't hang — never block the
request/loop indefinitely" (see references/ap-unbounded-call.md).

Resolution: implemented bounded retry (5 attempts, exponential backoff,
3s per-attempt timeout via AbortController). After attempts are exhausted the
call throws rather than hanging or retrying forever, so a caller gets a fast
bounded error instead of an indefinite hang. This does not fully satisfy the
literal "always get a number back" framing — flagged to the user.
