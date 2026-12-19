---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1477: `werkmeister feature up` rewrites `.werkmeister/werkmeister-context.md` when it no longer matches what it would generate now, so after `ingress.local_domain` (or the registry) changes the file names the hosts `feature up` serves, without `werkmeister workspace init`. An unchanged file is left alone.
