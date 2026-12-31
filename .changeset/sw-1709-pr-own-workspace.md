---
"werkmeister": patch
---

`werkmeister pr push`, `pr autosquash`, `pr rebase` and `pr thread` refuse a folder that is not a workspace directly in the workspaces root, so a made-up one can't act on another workspace's PR. `pr push`, `pr hold` and `pr thread --ask` no longer write a PR file that is a symlink out of the workspace or a hard link, `pr autosquash` and a rebase that regenerates nothing work in a private temporary folder instead of `.werkmeister/.gate`, and one that regenerates stops when a folder there links elsewhere. `pr thread` now accepts a `<user>/<workspace>-<slug>` branch only once the workspace's first PR has settled, as `pr push` does, and all three refuse it when it carries the name of another workspace on this machine; `pr new` refuses to make such a branch. After a conflict fix, `pr push` no longer commits the PR file on the record branch itself: it prints which file to commit.
