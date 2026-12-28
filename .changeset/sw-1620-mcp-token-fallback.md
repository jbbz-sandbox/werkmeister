---
"werkmeister": patch
---

SW-1620: `feature up` no longer refuses a workspace over a missing `WERKMEISTER_MCP_TOKEN` that the machine already holds. A service that lists it under `secrets:` now gets the token from `~/.werkmeister/mcp-token` when neither the workspace's `env_vars:` nor `secrets.env` sets it, so nobody copies it by hand. With no token anywhere, the message names the command that creates it, `werkmeister infra connect`. The token is also redacted from werkmeister's logs.
