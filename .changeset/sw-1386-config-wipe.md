---
"werkmeister-core": patch
"werkmeister": patch
---

`werkmeister machine config` and `machine setup` no longer rewrite a `config.yaml` that doesn't parse. Before, they read it as empty and wrote back only the settings they set, so paths, jira, ingress, projects and every other section were lost. Now `save()` refuses over a file it can't read or parse, or whose top level isn't a mapping, and the command exits 1 with `Could not read config.yaml, nothing changed: <reason>`. `machine setup` stops before its first question (SW-1386).
