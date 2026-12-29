---
"werkmeister": minor
"github-ingest": minor
---

SW-1454: inviting someone to the GitHub repo is all it takes to give them GitHub push events. `werkmeister machine setup` offers the sign-in, shows one code and restarts the daemon. It finds the broker in the new `repo.github_ingest` setting of a repo's `.werkmeister/services.yaml`, which `werkmeister machine ingest-login` also uses when neither its flags nor config.yaml name one.

The github-ingest broker now lets in anyone who can read a repo of an owner in the new, required `AllowedOwners` stack parameter. `AllowedUserIds` is removed: the next deploy needs `--parameters AllowedOwners=<org or user>` (docs/github-ingest.md, "Upgrading a stack that used `AllowedUserIds`").
