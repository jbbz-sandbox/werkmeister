---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1633: a PR file's `base:` that starts with `-` can no longer reach `git fetch` as an option. `base: "--upload-pack=<program>"` made `pr gate`, `pr new` and `pr watch` run that program. The base row now fails and nothing runs.
