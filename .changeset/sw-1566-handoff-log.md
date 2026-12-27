---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1566: when a step handed to the person writes a log, the generated stage contracts have the agent ask only whether it finished, gave an error or was skipped, and read the result from the log. A missing log means it did not run.
