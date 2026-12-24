---
"werkmeister": patch
"werkmeister-core": patch
---

`issue start`'s stale-CLI line now runs install-check's `check.sh` (`--pull` between waves; mid-wave a `git pull` and `--fix`, with no registry sync or daemon restart), and says when main moved again since your last pull. The generated step 0 asks what to do about a stale CLI as a choice instead of stopping with a sentence; the agent still never runs the fix.
