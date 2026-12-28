---
"werkmeister-core": patch
"werkmeister": patch
---

next-wave's launcher no longer counts a merged workspace's session toward `--cap` (SW-1623). That session stays open until the release, and the release waits for the whole wave, so once merged sessions filled every slot nothing queued could start. `start-rest.sh` now leaves out a workspace whose PRs have all merged, or that was abandoned or closed out, on each poll, and its `waiting:` line says how many: `waiting: 4 wave sessions running (cap 4, 2 merged not counted)`. `werkmeister internal session-live` prints a second line, `wave-ended <state>`, for such a workspace; its exit codes are unchanged. Core exports `waveEnded`.
