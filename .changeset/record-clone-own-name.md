---
"werkmeister": minor
"werkmeister-core": minor
---

The clone that holds workspace records is now named after its repo: `machine setup` clones `overrides.workspace_repo` to `<repos_root>/<its name>`, for example `werkmeister-workspace`. An existing `sandbox-workspace` clone stays in use where it is, so nothing to do on a machine that has one. If a folder of the new name is a clone of another repo, werkmeister says so and leaves it alone. How to move an old clone: `docs/configuration.md`, "overrides.workspace_repo". With no repo configured, the default is now `<you>/werkmeister-workspace`. In the SDK, `WORKSPACE_ROOT_REPO` is gone; `recordCheckout` gives the clone's path.
