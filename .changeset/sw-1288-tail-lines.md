---
"werkmeister-core": patch
---

SW-1288: for a background test, gate or `pr open` run, the generated PR rules (rule 3) and the ICM test steps now give the person a bare `tail -f <log>` for their own terminal and `! tail -n 50 <log>` for a quick look in the session, instead of a `! tail -f` that held the prompt and put the whole log into the session.
