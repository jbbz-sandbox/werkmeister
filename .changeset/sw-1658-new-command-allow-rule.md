---
"werkmeister": patch
"werkmeister-core": patch
---

ICM stage contracts: the pre-approved command step also applies when a stage adds a command, subcommand or action (SW-1658). It now has the spec name the existing allow rule that already matches the new command, or say that none does, after checking `AUTONOMOUS_RULES` and the other pre-approved lists.
