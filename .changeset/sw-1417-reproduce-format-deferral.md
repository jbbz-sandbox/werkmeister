---
"werkmeister-core": patch
"werkmeister": patch
---

The ICM bugfix and incident reproduce stage no longer conflicts with the run limits when the repo's `Format:` command needs a container that is not up: it leaves Format to the fix stage's format step, which runs once the container is up, and notes the deferral in `repro.md` (SW-1417).
