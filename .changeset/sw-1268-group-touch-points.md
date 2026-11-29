---
"werkmeister-core": patch
---

SW-1268: in a grouped bugfix workspace, the 01_reproduce contract asks the proposed fix to name each ticket's files, functions and workflow steps and to state that no two tickets edit the same or adjacent lines, so each commit reverts alone; where tickets must touch one line, each condition gets a step or file of its own.
