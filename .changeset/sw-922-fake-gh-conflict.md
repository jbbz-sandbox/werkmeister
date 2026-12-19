---
"werkmeister": patch
"werkmeister-core": patch
---

`with-fixture-workspace --gh-mergeable <MERGEABLE|CONFLICTING|UNKNOWN>` and `--gh-head <sha|origin>` (in-process `ghMergeable`, `ghHead`) set what the fake gh's `pr view` reports; `origin` is the PR branch's head in the fixture's bare origin at each view. `--session` (`session`) gives the fixture workspace a Claude Code session under its temp HOME, so `pr open` records it and `pr watch` checks the PR, waking the session only through the failing claude stub. Together, `--worktrees --gate --session --gh-mergeable CONFLICTING --gh-head origin workspace init --no-build --then pr open --then pr watch --then pr push` runs `pr watch`'s conflict wake and `pr push`'s lease end to end. A bad `--gh-mergeable` or `--gh-head` value exits 2 (SW-922).
