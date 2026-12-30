---
"werkmeister": minor
"werkmeister-core": minor
---

SW-1314: `werkmeister infra connect --dry-run` prints the environment and mounts each shared container would get, with secret values masked, and starts or changes nothing. `internal branch-cli infra connect --dry-run` does the same from a workspace's own build, so a branch's change to `shared-infra.yml` can be checked before it merges. `branch-cli` still refuses a plain `infra connect`. `werkmeister-core/compose_infra` exports `renderSharedInfra`. A `config.yaml` that isn't valid YAML is now reported without quoting its text, which can hold a secret, and with the line and column where the parser gives them.
