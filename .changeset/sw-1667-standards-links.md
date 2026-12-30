---
"werkmeister": patch
"werkmeister-core": patch
---

`werkmeister standards check` warns about each relative link in a standard that points at nothing or leaves the repo, naming the file and the target. It does not fail the check. In a JIT workspace, a link such as `../comments/STANDARD.md` now becomes that standard's skill, and any other `../` link gets its real GitHub address.
