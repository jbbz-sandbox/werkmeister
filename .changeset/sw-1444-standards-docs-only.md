---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1444: a PR from a worktree of the standards tree (`overrides.standards_dir`) no longer needs `skip_tests`. `pr gate` and `pr open` treat its files as docs and pass the tests row. Other repos with no services still fail until they get a registry entry or a reason.
