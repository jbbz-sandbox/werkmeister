---
"werkmeister": patch
---

The first stage of every ICM work type (Reproduce included) and the JIT `w9r-research` skill now say to learn what a generated `~/.werkmeister` file holds (`env.sh`, `config.yaml`, the Caddyfile) from its generator in the werkmeister source, `_ENV_MAP` for `env.sh`, or from one generated under a temp HOME, never from the person's real file; a comment or changeset that says what such a file holds cites the generator's file:line (SW-1421).
