---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1585: the generated stage contracts have the agent ask for checks only a person can run once, after the last review round's fixes are in and the agent's own checks pass. It asks earlier only when the result decides the design, and says so in the question. When a fix follows an answer, it asks again only for the checks that fix reaches.
