---
"werkmeister-core": patch
"werkmeister": patch
---

The bugfix workflow's reproduce stage now says to run the command an issue names and record its failure, with a unit test in addition to it, never instead of it (SW-1583). When the command can't run, `repro.md` says why.
