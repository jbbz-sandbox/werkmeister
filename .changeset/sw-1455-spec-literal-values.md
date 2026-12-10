---
"werkmeister": patch
"werkmeister-core": patch
---

The feature workflow's `02_spec` contract has a new step for a change to generated or user-facing text. Beside that text in `spec.md`, the spec cites the code line that defines each literal value (a cookie name, a flag, a path) and each condition the text states. A value copied from the ticket is checked there too (SW-1455).
