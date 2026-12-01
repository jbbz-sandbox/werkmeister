---
"werkmeister-core": patch
---

Two processes on the same host that rotate the machine log at once (the daemon and a CLI run, say) no longer lose up to 10 MB of older log. A rotation over the cap now takes the `machine-log` lock (the same lock files as `sandboxLock`, through a new non-waiting `tryLockSync`) and re-checks the size inside it, so the one that loses the race leaves the other's fresh file alone instead of moving it onto `werkmeister.1.jsonl`. A lock file now appears with its holder's PID already in it, so a contender that reads it at that moment no longer takes it for corrupt and steals a live lock; this applies to every `sandboxLock` too. A process in a container still can't see a host holder's PID, so between the two the lock can still be stolen (SW-1335).
