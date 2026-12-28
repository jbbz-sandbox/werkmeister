---
"werkmeister-core": patch
"werkmeister": patch
---

The feature workflow's research stage now checks a recommended timeout, poll interval or wait cap against every bound it races, and writes the worst-case sum beside the recommendation in `decisions.md` (SW-967).
