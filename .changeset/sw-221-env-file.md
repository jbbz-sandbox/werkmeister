---
"werkmeister-core": patch
---

SW-221: one `.env` reader, `readEnvFile` in `werkmeister-core/env_file`. The hand-rolled parsers in core, the CLI and the MCP server now read through it, so each unquotes a value `workspace init` quoted and reads a CRLF file the same way. `quoteEnvValue` and `unquoteEnvValue` move there too; `workspace_prompts` still exports them.
