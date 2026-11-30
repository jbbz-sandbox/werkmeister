---
"werkmeister": patch
---

SW-1173: a command that fails to load, a `config` whose model tiers can't be read, and a failed issue-tracker check in `infra connect` now also write an error line, with the error, to the machine log; the terminal text is unchanged.
