---
"werkmeister-core": patch
"werkmeister": patch
---

The bugfix workflow's reproduce stage now has a fix that unsets, drops or overrides an env var or flag list every place that reads it and what each one guards, and say how the change reaches each guard before the fix is decided (SW-1414).
