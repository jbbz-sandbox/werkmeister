---
"werkmeister-core": patch
---

SW-1722: `werkmeister machine migrate` reports a pre-rename `config.yaml` that isn't valid YAML by its path, line and column, and changes nothing. It no longer prints the bad line, or a parser warning about a value that starts with `!`: either can hold a secret.
