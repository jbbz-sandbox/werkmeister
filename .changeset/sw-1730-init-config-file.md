---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1730: `werkmeister workspace init --config <file>` (or `WERKMEISTER_WORKSPACE_CONFIG`) no longer ignores `dev_links` and `env_vars` without a word. `dev_links` is saved to the workspace's `workspace.yml`, so it reaches `compose.yml` now and on every later run. `env_vars` stops the init before it writes anything, with a message that says where to put the values (`workspace new` has made the folder by then: fix the file, then run `werkmeister workspace init` in it): a secret in `~/.werkmeister/secrets.env`, a value that is not secret in the workspace's own `workspace.yml`, which is committed and pushed. If you set `WERKMEISTER_WORKSPACE_CONFIG` to a file with `env_vars`, move them before the next init.
