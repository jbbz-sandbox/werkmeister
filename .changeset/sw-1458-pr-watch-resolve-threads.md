---
"werkmeister": minor
"werkmeister-core": minor
---

SW-1458: workspace PRs no longer stall at a merge queue that requires every review thread resolved. `pr watch`'s review wake lists each unresolved thread with its id, and the new `werkmeister pr thread [repo] <thread>` replies to it and resolves it: `--fixed <sha>` (the commit must be on the PR head), `--declined "<reason>"`, or `--outdated "<note>"` (it first checks the commented line is gone at the PR head). `--ask "<question>"` leaves the thread open and shows it at `/check-in`. ICM workspaces pre-approve it. `pr status`, `pr open` on an already-open PR and the install-check skill's `queue-pr.sh` name `<n> unresolved review threads: <links>`, and `queue-pr.sh` refuses to queue until there are none. Resolving needs the `repo` scope on a classic `gh` token (`gh auth refresh -s repo`), or Pull requests: Read and write on a fine-grained one.
