---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1603: a session that ends no longer stops its workspace's containers while a PR gate runs there (`werkmeister pr gate`, or the gate in `pr open`), as a detached one does: the auto-stop took them down mid-row. Every stop werkmeister makes now leaves a record that names what asked for it, and the gate prints it for a row the stop broke: `feature stop`, Stop on a card, the `stop` tool, the session's auto-stop, `pr open`, a merged PR, `feature down`, removing a service or a worktree, `machine clean --all`, and a gate stopping what it started. Restart the host daemon after upgrading: an older one doesn't name the auto-stop.
