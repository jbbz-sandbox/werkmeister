---
"werkmeister-core": patch
---

SW-627: a service's registered test command is no longer allowed segment by segment on the host, and an autonomous gate outside a person's terminal refuses a branch-rewritten `test:`, `lint:` or `release_check:` in a container that holds the docker socket or host folders. Existing workspaces drop the old rules on refresh or `werkmeister machine migrate`.
