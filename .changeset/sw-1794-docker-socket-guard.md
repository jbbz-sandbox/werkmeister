---
"werkmeister": minor
---

In a workspace, the Bash hook now refuses a `docker run` or `docker create` that would give the new container the Docker socket, and says why: `-v` or `--mount` of the socket or a folder that holds it, `--use-api-socket`, and `--volumes-from` a container that mounts it, `:ro` included. It also refuses `--volumes-from` when that container's mounts can't be read. Existing workspaces get it with the upgrade. See "Docker socket guard" in `docs/guardrails.md`.
