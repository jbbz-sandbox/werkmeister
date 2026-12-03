---
"werkmeister": patch
---

The `werkmeister` command now starts node without `--preserve-symlinks`, whether that flag came from `NODE_PRESERVE_SYMLINKS` or `NODE_OPTIONS`. With it, node kept pnpm link paths, and Docker commands such as `pr gate` failed with `Cannot find module 'docker-modem'`; the MCP server's GitHub ingest failed the same way loading `@aws-sdk/client-sqs`. Other `NODE_OPTIONS` are passed on unchanged (SW-1412).
