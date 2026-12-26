---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1501: `with-temp-home --claude-token` keeps its token file outside the temporary HOME, and the commands Claude starts no longer inherit the file's path, so a probe's model isn't handed your OAuth token. Rerun `werkmeister workspace init` in a workspace to regenerate its script.
