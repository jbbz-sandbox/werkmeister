---
"werkmeister-core": patch
"werkmeister": patch
---

`werkmeister pr rebase` (and `pr rebase --autosquash`) run the registry's `regenerate:` in a throwaway container, a `docker run --rm` of the service's image, instead of `docker exec` in the service container. The throwaway container mounts only the worktree at `/app` and the feature's own volumes (its `node_modules` and pnpm tools), and takes only `PATH` and `COREPACK_*` from the service's env. It has no Docker socket, no `~/.werkmeister`, and none of the pnpm store or turbo cache volumes that every workspace's container shares. The check that the service container's `/app` is this worktree stays, and so does `with-temp-home --clean-home` (SW-1368).
