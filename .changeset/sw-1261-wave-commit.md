---
"werkmeister": patch
---

SW-1261: `werkmeister issue start`'s CLI check now accepts the commit the current wave started from. `install-check`'s `check.sh --pull` records it in `~/.werkmeister/wave.json` once the registry syncs, and a dev link that contains it reads current however far `origin/main` has moved since, so a mid-wave start no longer stops on "N commits behind origin/main". A link older than the wave's commit still reads stale; with no wave recorded, the check compares with `origin/main` as before.
