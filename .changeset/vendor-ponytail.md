---
"werkmeister": patch
---

Workspaces now carry the two ponytail skills they use, as `w9r-ponytail` and `w9r-ponytail-review` (vendored from DietrichGebert/ponytail v5.3.3, MIT). `w9r-implement` loads `w9r-ponytail`, and the ICM review step runs `w9r-ponytail-review`, so a machine without the ponytail plugin no longer loses the coding rules or falls back to a hand review. `werkmeister machine setup` no longer offers the ponytail plugin, and devcontainers no longer install it. A plugin already installed is left alone. Run `werkmeister skills sync` in an existing workspace to add the new skills.
