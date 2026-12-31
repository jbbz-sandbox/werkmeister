---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1731: werkmeister commits a workspace's record only when the workspace folder's `.git` is its own. If an agent or a container swapped it for another workspace's, or for a repo of its own, the record commit that `pr open`, `pr status`, `feature up`, `workspace init`, `machine migrate` and close-out make is not made, runs no git there, and says so. Before, such a commit could land on another workspace's branch, or run a command that repo's config named. Close-out deletes nothing in that case. A record commit and its push also leave submodules alone, so a command in a submodule's git config no longer runs. One gap is still open: a submodule added at the very moment of the commit can be missed (SW-1762). A record commit is refused when the record repo's `core.hooksPath` is a relative path (such as `.githooks` or Husky's `.husky/_`) or a folder in the workspace, since the workspace could then run its own hooks on your machine: set it to a full path outside the workspaces.
