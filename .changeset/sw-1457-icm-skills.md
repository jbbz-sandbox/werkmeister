---
"werkmeister": patch
"werkmeister-core": patch
---

An icm workspace now gets the `w9r-ponytail` and `w9r-ponytail-review` skills its stage contracts invoke: `werkmeister workspace init` writes them into `.claude/skills/`, `werkmeister skills check` names each missing or stale skill file and exits 1, and `werkmeister skills sync` writes them back. Before, icm init wrote no skills, so the contracts' `w9r-ponytail` steps failed with "Unknown skill" and `skills check` said nothing. Run `werkmeister skills sync` in an icm workspace created before this release (SW-1457).
