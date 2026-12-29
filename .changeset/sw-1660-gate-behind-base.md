---
"werkmeister": patch
"werkmeister-core": patch
---

`werkmeister pr gate --tests` warns before the tests when a branch that is not pushed yet is behind its base, with the number of commits and the rebase to run (SW-1660). `pr open` rebases such a branch, when that applies cleanly, and runs the tests again, so the full gate used to run twice with nothing said. The gate still passes or fails on its rows alone, and a failed fetch doesn't stop it. The ICM gate step now says to bring such a branch up to date first.
