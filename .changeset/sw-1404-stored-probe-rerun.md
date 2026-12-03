---
"werkmeister-core": patch
"werkmeister": patch
---

The ICM bugfix and incident exercise stage now says how to rerun a reproduce probe the fix stage moved to `stages/01_reproduce/output/` when it imports package dependencies: node can't resolve them there (`ERR_MODULE_NOT_FOUND`), so copy it back into the package folder it was written in, run it with the command `repro.md` recorded, then delete the copy (SW-1404).
