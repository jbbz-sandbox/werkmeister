---
"werkmeister": patch
---

`machine detect --assist` on Codex reads only the scanned repo and system files, no longer the rest of your home folder, and its shell no longer sees your environment variables beyond basic ones such as `HOME` and `PATH`.
