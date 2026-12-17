---
"werkmeister": patch
---

`--work-type` on `workspace new` and `workspace init` accepts a repo or user workflow type (a folder in `.werkmeister/workflows/`), not only the built-in types. A value that isn't lowercase and hyphen-separated is refused, as in the Create form (SW-1469).
