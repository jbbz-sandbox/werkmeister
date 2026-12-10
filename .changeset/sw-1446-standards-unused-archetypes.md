---
"werkmeister": patch
"werkmeister-core": patch
---

`werkmeister standards check` validates the standards of only the archetypes some service uses. An unused archetype that names a missing module prints a warning and no longer fails the check; the MCP `standards` tool returns it in a new `warnings` field (SW-1446).
