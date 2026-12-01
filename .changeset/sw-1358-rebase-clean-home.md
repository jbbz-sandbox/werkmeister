---
"werkmeister-core": patch
"werkmeister": patch
---

`werkmeister pr rebase` now runs the registry's `regenerate:` step under `with-temp-home --clean-home`, as the pr gate runs its tests: a regenerate step that writes a werkmeister home in its temporary HOME fails the rebase, which is aborted and leaves the branch as it was. The `pr rebase` help says what that guards and what it doesn't (the container still mounts the real `~/.werkmeister` and the Docker socket), and no longer says ICM workspaces pre-approve it: no mode does (SW-1358).
