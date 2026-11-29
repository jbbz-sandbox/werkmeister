---
"werkmeister": patch
---

SW-1293: the wave recorded by `install-check`'s `check.sh --pull` relaxes `werkmeister issue start`'s CLI check only while the wave runs: while a `focus` workspace has not merged, shipped, been abandoned or closed out (check-in's wave-end rule). After that, a single ticket started between waves is checked against `origin/main` again, and a stale read says the wave has ended. Core exports `waveRunning`. `check.sh --pull` now writes `wave.json` where the CLI reads it, beside `$WERKMEISTER_CONFIG_FILE` when that is set, not always under `$HOME/.werkmeister`.
