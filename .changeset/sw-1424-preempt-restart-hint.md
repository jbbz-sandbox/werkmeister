---
"werkmeister-core": patch
---

SW-1424: when capacity frees and some of a workspace's containers are still stopped, the "Capacity freed" message no longer tells the session to start them as its next step. It still lists them, says `werkmeister pr gate` and `pr open` start what their tests need by themselves, and gives `werkmeister feature up --service <name>` as needed only before a manual test or exercise run. A session about to run `pr open` had waited over 10 minutes on capacity for a start the gate then made anyway.
