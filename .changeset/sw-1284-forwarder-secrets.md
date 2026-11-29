---
"werkmeister": patch
---

SW-1284: the `w9r-k8s-forwards` container no longer gets all of `~/.werkmeister/secrets.env` as its `env_file`, so the Jira token and the `GITHUB_INGEST_*` AWS keys no longer show in its `docker inspect` or `docker exec env`. It gets only the two keys its entrypoint reads, `MONGO_PASSWORD` and `MONGO_USER`, when secrets.env sets them. The change reaches a running forwarder the next time `werkmeister infra connect` recreates it.
