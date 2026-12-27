---
"werkmeister": minor
---

A machine carries only the services and k8s forwards of the repos it develops. `werkmeister machine setup` lists the checked-out repos, all on by default, and leaves the ones you untick out of the registry (`disabled_fragments` in `~/.werkmeister/services.local.yaml`). When no repo that is on declares a k8s forward, `werkmeister infra up` and `infra connect` no longer start the `k8s-forwards` container, and remove one left from before. `werkmeister workspace new` for a repo that is off stops before creating anything and says how to turn it on. Generated `infrastructure:` entries now name their `repo:`.
