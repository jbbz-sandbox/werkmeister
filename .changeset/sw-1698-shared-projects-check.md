---
"werkmeister": patch
"werkmeister-core": patch
---

`werkmeister standards check`, with or without `--tree`, also validates the shared `.werkmeister/projects.yaml` in the folder it checks. It exits 1 on an email, a `default` or a key that looks like a secret, which would make werkmeister ignore the whole file, so you can catch it before you merge.
